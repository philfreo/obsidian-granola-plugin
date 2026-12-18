import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { GranolaAuthProvider } from "./auth";
import { nodeFetch } from "./fetch";
import { parsePagination } from "./response-parser";
import { readTranscript, TRANSCRIPT_PAGE_CHARS } from "./paging";

const MCP_SERVER_URL = "https://mcp.granola.ai/mcp";

export type SyncTimeRange = "this_week" | "last_week" | "last_30_days";

/** The span a sync covers, as search_meetings' from_date and to_date. */
export interface SyncWindow {
	from: string;
	to: string;
}

/** The most meetings search_meetings returns on one page. */
const SEARCH_PAGE_SIZE = 100;

/** Pages followed in one sync, so a server that keeps handing back a cursor can't loop forever. */
const MAX_SEARCH_PAGES = 50;

/**
 * The span a time range covers. Weeks start on Monday, and every span starts
 * at midnight: Granola reads a bare date in the timezone set in Granola. A
 * span that runs up to today ends at this moment rather than at today's date,
 * because one reaching past now makes Granola put up to 50 upcoming calendar
 * events at the top of the first page.
 */
export function syncWindow(range: SyncTimeRange, now: Date): SyncWindow {
	const day = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
	const monday = -((now.getDay() + 6) % 7);
	switch (range) {
		case "this_week":
			return { from: localDate(day(monday)), to: now.toISOString() };
		case "last_week":
			return { from: localDate(day(monday - 7)), to: localDate(day(monday - 1)) };
		case "last_30_days":
			return { from: localDate(day(-30)), to: now.toISOString() };
	}
}

function localDate(date: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Build the search_meetings arguments for one page.
 *
 * Without `attended_only` the search covers every meeting the account can
 * see, which includes workspace-visible meetings the user neither recorded
 * nor attended. `attended_only` keeps the meetings the user captured or is
 * listed on as a creator or attendee, so notes a colleague shared with them
 * stay in while the rest of the workspace drops out.
 *
 * `workspace_only` is deliberately never sent: it is an AND filter that
 * would restrict the results to workspace-visible meetings only.
 */
export function buildSearchMeetingsArgs(
	dates: SyncWindow,
	onlyMyMeetings: boolean,
	cursor?: string,
): Record<string, unknown> {
	const args: Record<string, unknown> = {
		from_date: dates.from,
		to_date: dates.to,
		limit: SEARCH_PAGE_SIZE,
	};
	if (onlyMyMeetings) args.attended_only = true;
	if (cursor) args.cursor = cursor;
	return args;
}

export class GranolaMcpClient {
	private client: Client | null = null;
	private authProvider: GranolaAuthProvider;

	constructor(authProvider: GranolaAuthProvider) {
		this.authProvider = authProvider;
	}

	get isConnected(): boolean {
		return this.client !== null;
	}

	async connect(): Promise<void> {
		await this.disconnect();
		this.client = new Client({
			name: "obsidian-granola-sync",
			version: "2.0.0",
		});
		const transport = new StreamableHTTPClientTransport(
			new URL(MCP_SERVER_URL),
			{ authProvider: this.authProvider, fetch: nodeFetch },
		);
		try {
			await this.client.connect(transport);
		} catch (e) {
			this.client = null;
			throw e;
		}
	}

	async disconnect(): Promise<void> {
		if (this.client) {
			try {
				await this.client.close();
			} catch {
				// ignore close errors
			}
			this.client = null;
		}
	}

	async finishAuth(authorizationCode: string): Promise<void> {
		// Create a transport just for the token exchange.
		// It uses the same authProvider which has the code verifier from the auth flow.
		const transport = new StreamableHTTPClientTransport(
			new URL(MCP_SERVER_URL),
			{ authProvider: this.authProvider, fetch: nodeFetch },
		);
		await transport.finishAuth(authorizationCode);
	}

	/**
	 * The meetings in a time range, as the text of every search_meetings page
	 * joined together. Pages can come back short or empty, so they're followed
	 * for as long as Granola hands back a cursor.
	 */
	async searchMeetings(
		timeRange: SyncTimeRange,
		onlyMyMeetings: boolean,
		now = new Date(),
	): Promise<string> {
		const dates = syncWindow(timeRange, now);
		const pages: string[] = [];
		let cursor = "";
		do {
			const page = await this.callToolText(
				"search_meetings",
				buildSearchMeetingsArgs(dates, onlyMyMeetings, cursor),
			);
			pages.push(page);
			const next = parsePagination(page);
			if (next.incomplete) {
				console.warn("Granola: the meeting search ended early, so some meetings may not sync");
			}
			cursor = next.cursor === cursor ? "" : next.cursor;
		} while (cursor && pages.length < MAX_SEARCH_PAGES);
		return pages.join("\n");
	}

	/**
	 * `attachments` is passed either way rather than left to Granola's default:
	 * "none" keeps the response free of image descriptions nobody will read.
	 */
	async getMeetings(meetingIds: string[], attachments: "list" | "none"): Promise<string> {
		return this.callToolText("get_meetings", { meeting_ids: meetingIds, attachments });
	}

	/**
	 * One attachment's image, as the base64 Granola sends inline.
	 *
	 * Asked for one at a time: a response holds about 6 MB of images, so a
	 * batch of full-size screenshots comes back partly deferred, and a single
	 * image needs no pairing of pictures with their metadata. The signed URL
	 * alongside it is ignored, since the image is already here.
	 */
	async getAttachmentImage(meetingId: string, attachmentId: string): Promise<AttachmentImage> {
		const content = await this.callToolContent("get_meeting_attachment", {
			meeting_id: meetingId,
			attachment_id: attachmentId,
		});
		const image = content.find((c) => c.type === "image" && typeof c.data === "string");
		if (!image) {
			const text = content.map((c) => c.text ?? "").join("\n").trim();
			throw new Error(`No image for attachment ${attachmentId}: ${text || "empty response"}`);
		}
		return { data: image.data!, mimeType: image.mimeType ?? "" };
	}

	/**
	 * The whole transcript. Granola returns at most `max_chars` per call (default
	 * 40,000, cap 80,000), cut at an utterance boundary, so this asks for the
	 * largest page and follows `next_offset` until `truncated` is false.
	 */
	async getTranscript(meetingId: string): Promise<string> {
		return readTranscript((offset) =>
			this.callToolText("get_meeting_transcript", {
				meeting_id: meetingId,
				max_chars: TRANSCRIPT_PAGE_CHARS,
				...(offset ? { offset } : {}),
			}),
		);
	}

	async getAccountInfo(): Promise<string> {
		return this.callToolText("get_account_info", {});
	}

	private async callToolText(name: string, args: Record<string, unknown>): Promise<string> {
		return (await this.callToolContent(name, args))
			.filter((c) => c.type === "text" && typeof c.text === "string")
			.map((c) => c.text!)
			.join("\n");
	}

	private async callToolContent(name: string, args: Record<string, unknown>): Promise<ToolContent[]> {
		if (!this.client) {
			throw new Error("Not connected to Granola");
		}
		const result = await this.client.callTool({ name, arguments: args });
		const content = (result.content ?? []) as ToolContent[];
		// A tool error comes back as an ordinary reply with `isError` set. Read
		// as data, its text would be written as a transcript, or end a paged
		// list early because it has no pagination tag.
		if (result.isError) {
			const text = content.map((c) => c.text ?? "").join("\n").trim();
			throw new Error(`Granola ${name} failed: ${text || "no details"}`);
		}
		return content;
	}
}

/** A block of a tool result: text, or an image as base64 with its MIME type. */
interface ToolContent {
	type: string;
	text?: string;
	data?: string;
	mimeType?: string;
}

export interface AttachmentImage {
	/** Base64-encoded image bytes. */
	data: string;
	mimeType: string;
}
