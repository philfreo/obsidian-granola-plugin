import { describe, it, expect, vi } from "vitest";
import { buildSearchMeetingsArgs, GranolaMcpClient, syncWindow } from "./mcp-client";
import type { GranolaAuthProvider } from "./auth";

// Thursday 10 December 2026, 3:30 PM local time.
const THURSDAY = new Date(2026, 11, 10, 15, 30);

describe("syncWindow", () => {
	it("runs this week from Monday up to now", () => {
		expect(syncWindow("this_week", THURSDAY)).toEqual({
			from: "2026-12-07",
			to: THURSDAY.toISOString(),
		});
	});

	it("starts this week today on a Monday", () => {
		const monday = new Date(2026, 11, 7, 9, 0);
		expect(syncWindow("this_week", monday).from).toBe("2026-12-07");
	});

	it("starts this week six days back on a Sunday", () => {
		const sunday = new Date(2026, 11, 13, 9, 0);
		expect(syncWindow("this_week", sunday).from).toBe("2026-12-07");
	});

	it("covers last week from Monday through Sunday", () => {
		expect(syncWindow("last_week", THURSDAY)).toEqual({ from: "2026-11-30", to: "2026-12-06" });
	});

	it("carries last week back across a month boundary", () => {
		const monday = new Date(2026, 2, 2, 9, 0);
		expect(syncWindow("last_week", monday)).toEqual({ from: "2026-02-23", to: "2026-03-01" });
	});

	it("runs the last 30 days from midnight 30 days ago up to now", () => {
		expect(syncWindow("last_30_days", THURSDAY)).toEqual({
			from: "2026-11-10",
			to: THURSDAY.toISOString(),
		});
	});
});

describe("buildSearchMeetingsArgs", () => {
	const dates = { from: "2026-11-10", to: "2026-12-10T20:30:00.000Z" };

	it("asks for meetings the user captured or attended", () => {
		expect(buildSearchMeetingsArgs(dates, true)).toEqual({
			from_date: "2026-11-10",
			to_date: "2026-12-10T20:30:00.000Z",
			limit: 100,
			attended_only: true,
		});
	});

	it("omits attended_only when syncing every visible meeting", () => {
		expect(buildSearchMeetingsArgs(dates, false)).not.toHaveProperty("attended_only");
	});

	it("never sends workspace_only, which would exclude private meetings", () => {
		expect(buildSearchMeetingsArgs(dates, true)).not.toHaveProperty("workspace_only");
		expect(buildSearchMeetingsArgs(dates, false)).not.toHaveProperty("workspace_only");
	});

	it("passes a cursor only when there is one", () => {
		expect(buildSearchMeetingsArgs(dates, true)).not.toHaveProperty("cursor");
		expect(buildSearchMeetingsArgs(dates, true, "")).not.toHaveProperty("cursor");
		expect(buildSearchMeetingsArgs(dates, true, "abc")).toHaveProperty("cursor", "abc");
	});
});

describe("searchMeetings", () => {
	const page = (ids: string[], pagination: string) =>
		`<pagination ${pagination} />\n<meetings_data>${ids.map((id) => `<meeting id="${id}" title="T"></meeting>`).join("")}</meetings_data>`;

	/** A client whose search_meetings answers come from `pages`, in order. */
	function clientReturning(pages: string[]) {
		const callTool = vi.fn(async () => ({ content: [{ type: "text", text: pages.shift() ?? "" }] }));
		const mcp = new GranolaMcpClient({} as GranolaAuthProvider);
		(mcp as unknown as { client: { callTool: typeof callTool } }).client = { callTool };
		return { mcp, callTool };
	}

	it("follows next_cursor until the last page", async () => {
		const { mcp, callTool } = clientReturning([
			page(["not_a", "not_b"], 'has_more="true" completion_status="more_available" next_cursor="c1"'),
			page([], 'has_more="true" completion_status="more_available" next_cursor="c2"'),
			page(["not_c"], 'has_more="false" completion_status="exhausted"'),
		]);

		const text = await mcp.searchMeetings("this_week", true, THURSDAY);

		expect(callTool).toHaveBeenCalledTimes(3);
		const cursors = callTool.mock.calls.map(
			(call) => ((call as unknown[])[0] as { arguments: { cursor?: string } }).arguments.cursor,
		);
		expect(cursors).toEqual([undefined, "c1", "c2"]);
		expect(text.match(/<meeting /g)).toHaveLength(3);
	});

	it("stops when the same cursor comes back", async () => {
		const stuck = 'has_more="true" completion_status="more_available" next_cursor="c1"';
		const { mcp, callTool } = clientReturning([page(["not_a"], stuck), page(["not_b"], stuck), page(["not_c"], stuck)]);

		await mcp.searchMeetings("this_week", true, THURSDAY);

		expect(callTool).toHaveBeenCalledTimes(2);
	});
});
