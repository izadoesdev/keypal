// Shared brand data for the custom pages and layout slots.

export const REPO = "https://github.com/izadoesdev/keypal";
export const NPM = "https://www.npmjs.com/package/keypal";

/** The pixel key mark, one character per cell ("#" is filled). */
export const KEY_ROWS = [
	"..######..............",
	".########.............",
	"###....###############",
	"###....###############",
	".########......##..##.",
	"..######.......##..##.",
];

/** 5x7 pixel digits for the 404 page. */
export const DIGITS: Record<string, string[]> = {
	"0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
	"4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
};

export type Pixel = { x: number; y: number };

/** Filled cells of a pixel grid, scaled to `size` units per cell. */
export function pixelsOf(rows: string[], size: number, offsetX = 0): Pixel[] {
	return rows.flatMap((row, y) =>
		[...row].flatMap((cell, x) =>
			cell === "#" ? [{ x: offsetX + x * size, y: y * size }] : []
		)
	);
}
