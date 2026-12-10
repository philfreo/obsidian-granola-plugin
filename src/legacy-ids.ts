/**
 * Granola identified meetings by UUID until late 2026 and now uses ids like
 * `not_1a2B3c4D5e6F7g`. A note synced before the switch still carries the UUID
 * as its `granola_id`, which no listing mentions any more, so without help
 * sync would take the note for missing and write the meeting again.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DAY_MS = 24 * 60 * 60 * 1000;

export function isLegacyMeetingId(id: string): boolean {
	return UUID.test(id);
}

/** Midnight UTC of a value starting with a YYYY-MM-DD date; NaN otherwise. */
function dayMs(date: string): number {
	const match = date.match(/^\d{4}-\d{2}-\d{2}/);
	return match ? Date.parse(`${match[0]}T00:00:00Z`) : NaN;
}

/**
 * The old ids worth asking Granola about: notes dated within a day of a listed
 * meeting that has no note, since only those can be one of them. The day's
 * slack covers a note dated in a different timezone from the listing.
 *
 * A note whose date can't be read could be any meeting, so it is always
 * included, and so is every note when a listed meeting's date can't be read.
 */
export function legacyCandidates(
	notes: Array<{ id: string; date: string | null }>,
	unmatchedDates: string[],
): string[] {
	if (unmatchedDates.length === 0) return [];
	const days = unmatchedDates.map(dayMs);
	if (days.some(isNaN)) return notes.map((note) => note.id);

	const from = Math.min(...days) - DAY_MS;
	const to = Math.max(...days) + DAY_MS;
	return notes
		.filter(({ date }) => {
			const day = date === null ? NaN : dayMs(date);
			return isNaN(day) || (day >= from && day <= to);
		})
		.map((note) => note.id);
}

/**
 * Point a note's `granola_id` at the meeting's current id, rewriting only that
 * property's line in the frontmatter and keeping its quotes, so nothing else
 * in the note moves. A note whose frontmatter doesn't carry the old id comes
 * back unchanged.
 */
export function replaceGranolaId(content: string, oldId: string, newId: string): string {
	const frontmatter = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
	if (!frontmatter) return content;

	const escaped = oldId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const line = new RegExp(`^(granola_id:[ \\t]*)(["']?)${escaped}\\2([ \\t]*\\r?)$`, "m");
	const block = frontmatter[0];
	const updated = block.replace(
		line,
		(_, key: string, quote: string, rest: string) => `${key}${quote}${newId}${quote}${rest}`,
	);
	return updated === block ? content : updated + content.slice(block.length);
}
