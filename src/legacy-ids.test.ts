import { describe, it, expect } from "vitest";
import { isLegacyMeetingId, legacyCandidates, replaceGranolaId } from "./legacy-ids";

const OLD = "0b8e2a3c-5d71-4f2a-9c11-2e6f4a7b9d30";
const NEW = "not_1a2B3c4D5e6F7g";

describe("isLegacyMeetingId", () => {
	it("recognizes a UUID and nothing else", () => {
		expect(isLegacyMeetingId(OLD)).toBe(true);
		expect(isLegacyMeetingId(OLD.toUpperCase())).toBe(true);
		expect(isLegacyMeetingId(NEW)).toBe(false);
		expect(isLegacyMeetingId("{{id}}")).toBe(false);
		expect(isLegacyMeetingId("")).toBe(false);
	});
});

describe("legacyCandidates", () => {
	const notes = [
		{ id: "a", date: "2026-11-01" },
		{ id: "b", date: "2026-11-18" },
		{ id: "c", date: "2026-11-19" },
		{ id: "d", date: null },
		{ id: "e", date: "November 19" },
	];

	it("asks about notes dated within a day of a meeting that has no note", () => {
		expect(legacyCandidates(notes, ["2026-11-19"])).toEqual(["b", "c", "d", "e"]);
		expect(legacyCandidates(notes, ["2026-11-02", "2026-11-17"])).toEqual(["a", "b", "d", "e"]);
	});

	it("always includes a note whose date can't be read", () => {
		expect(legacyCandidates(notes, ["2026-12-09"])).toEqual(["d", "e"]);
	});

	it("asks about nothing when every listed meeting already has a note", () => {
		expect(legacyCandidates(notes, [])).toEqual([]);
	});

	it("asks about every note when a listed meeting's date can't be read", () => {
		expect(legacyCandidates(notes, ["2026-12-09", ""])).toEqual(["a", "b", "c", "d", "e"]);
	});
});

describe("replaceGranolaId", () => {
	it("rewrites only the granola_id line", () => {
		const note = `---\ngranola_id: ${OLD}\ntitle: Weekly Sync\n---\n\nBody mentions ${OLD}.\n`;
		expect(replaceGranolaId(note, OLD, NEW)).toBe(
			`---\ngranola_id: ${NEW}\ntitle: Weekly Sync\n---\n\nBody mentions ${OLD}.\n`,
		);
	});

	it("keeps the quotes the value was written with", () => {
		expect(replaceGranolaId(`---\ngranola_id: "${OLD}"\n---\n`, OLD, NEW)).toBe(
			`---\ngranola_id: "${NEW}"\n---\n`,
		);
		expect(replaceGranolaId(`---\ngranola_id: '${OLD}'\n---\n`, OLD, NEW)).toBe(
			`---\ngranola_id: '${NEW}'\n---\n`,
		);
	});

	it("handles Windows line endings", () => {
		expect(replaceGranolaId(`---\r\ngranola_id: ${OLD}\r\ndate: 2026-11-19\r\n---\r\n`, OLD, NEW)).toBe(
			`---\r\ngranola_id: ${NEW}\r\ndate: 2026-11-19\r\n---\r\n`,
		);
	});

	it("leaves a note alone when its frontmatter doesn't carry the old id", () => {
		const other = `---\ngranola_id: ${NEW}\n---\n`;
		expect(replaceGranolaId(other, OLD, NEW)).toBe(other);
		const noFrontmatter = `granola_id: ${OLD}\n`;
		expect(replaceGranolaId(noFrontmatter, OLD, NEW)).toBe(noFrontmatter);
		const nested = `---\nmeta:\n  granola_id: ${OLD}\n---\n`;
		expect(replaceGranolaId(nested, OLD, NEW)).toBe(nested);
	});
});
