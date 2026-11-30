// Splits a page into "text units": the text of each block element
// (paragraph, table cell, list item, ...). These are what an ML model reads.
//
// Each unit keeps track of which text node every character came from, so a
// model's prediction (start/end character offsets) can be mapped back to the
// exact text nodes on the page.
//
// The same function is used when exporting units for a model and when scoring
// the model's predictions, so offsets always line up.

const BLOCK_SELECTOR =
    "p, div, td, th, li, dd, dt, h1, h2, h3, h4, h5, h6, label, address, " +
    "section, article, blockquote, header, footer, main, nav, aside, figcaption, " +
    "caption, legend, button, option, pre, body";

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT", "OPTION"]);

function extractTextUnits(document) {
    const NodeFilter = document.defaultView.NodeFilter;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const units = [];
    const byBlock = new Map();

    let node;
    while ((node = walker.nextNode())) {
        const parent = node.parentElement;
        if (!parent || SKIP_TAGS.has(parent.tagName)) continue;

        const block = parent.closest(BLOCK_SELECTOR) || document.body;
        let unit = byBlock.get(block);
        if (!unit) {
            unit = { block, text: "", segments: [] };
            byBlock.set(block, unit);
            units.push(unit);
        }

        // Keep words from neighbouring nodes apart ("Name" + "Rohan" -> "Name Rohan")
        if (unit.text && !/\s$/.test(unit.text) && !/^\s/.test(node.textContent)) {
            unit.text += " ";
        }

        const start = unit.text.length;
        unit.text += node.textContent;
        unit.segments.push({ node, start, end: unit.text.length });
    }

    return units
        .filter((u) => u.text.trim().length > 0)
        .map((u, id) => ({ id, ...u }));
}

// Turns a predicted character span inside a unit into one piece per text node.
function spanToNodePieces(unit, start, end) {
    const pieces = [];
    for (const seg of unit.segments) {
        const s = Math.max(start, seg.start);
        const e = Math.min(end, seg.end);
        if (e > s) {
            const text = seg.node.textContent.slice(s - seg.start, e - seg.start);
            if (text.trim()) pieces.push({ node: seg.node, text: text.trim() });
        }
    }
    return pieces;
}

module.exports = { extractTextUnits, spanToNodePieces };
