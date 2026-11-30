const originalTextMap = new Map();
const originalInputMap = new Map();
const originalContextMap = new Map();
const inputDetectionRules = globalThis.INPUT_DETECTION_RULES;
const textDetectionRules = globalThis.TEXT_DETECTION_RULES;

function scanPage() {
    const sensitiveElements = [];
    nodeContextCache = new WeakMap();
    headerRowCache = new WeakMap();
    const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT
    );

    let node;

    while ((node = walker.nextNode())) {
        const rawText = originalTextMap.has(node)
            ? originalTextMap.get(node)
            : node.textContent;
        const text = rawText.trim();
        const leadingSpace = rawText.length - rawText.trimStart().length;

        if (!text) continue;

        const element = node.parentElement;
        if (element && ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(element.tagName)) {
            continue;
        }

        textDetectionRules.forEach((rule) => {
            const matches = text.matchAll(rule.pattern);
            for (const match of matches) {
                if (rule.validate) {
                    const context = getMatchContext(node, leadingSpace + match.index, match[0].length);
                    if (!rule.validate(match[0], context)) continue;
                }
                sensitiveElements.push({
                    category: rule.category,
                    tag: element?.tagName,
                    type: "text",
                    element: element,
                    textNode: node,
                    matchedText: match[0]
                });
            }
        });
    }

    const inputs = document.querySelectorAll("input, textarea, select");

    inputs.forEach((input) => {
        const tag = input.tagName?.toLowerCase() || "unknown";
        const type = (
            input.getAttribute("type") || tag
        ).toLowerCase();

        // Buttons, search boxes etc. never hold personal data.
        if (IGNORED_INPUT_TYPES.includes(type)) return;

        const metadataTokens = tokenize([
            input.name,
            input.id,
            input.getAttribute("placeholder"),
            input.getAttribute("aria-label"),
            input.getAttribute("autocomplete")
        ].join(" "));

        // Score every rule and keep only the best one, so an
        // "email-address" field is Email (not also Home Address) and a
        // CVV field typed as password is CVV (not also Password).
        let bestRule = null;
        let bestScore = 0;

        inputDetectionRules.forEach((rule) => {
            let score = rule.types.includes(type) ? 2 : 0;

            rule.keywords.forEach((keyword) => {
                const keywordTokens = tokenize(keyword);
                if (containsSequence(metadataTokens, keywordTokens)) {
                    score += keywordTokens.length;
                }
            });

            const excluded = (rule.exclude || []).some((word) =>
                containsSequence(metadataTokens, tokenize(word))
            );

            if (!excluded && score > bestScore) {
                bestScore = score;
                bestRule = rule;
            }
        });

        if (bestRule) {
            sensitiveElements.push({
                category: bestRule.category,
                tag: input.tagName,
                type: type,
                element: input,
                field: input.name || input.id || "Unnamed field"
            });
        }
    });
    const contextResults = detectContextualData();
    sensitiveElements.push(...contextResults);
    return sensitiveElements;
}

const IGNORED_INPUT_TYPES = [
    "search", "submit", "button", "reset", "image", "range", "color"
];

// "firstName", "first_name", "first-name" -> ["first", "name"]
function tokenize(value) {
    return (value || "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}

// true if `tokens` contains `sequence` as consecutive words
function containsSequence(tokens, sequence) {
    if (!sequence.length) return false;
    for (let i = 0; i <= tokens.length - sequence.length; i++) {
        if (sequence.every((word, j) => tokens[i + j] === word)) return true;
    }
    return false;
}

const BLOCK_SELECTOR =
    "p, div, td, th, li, dd, dt, h1, h2, h3, h4, h5, h6, label, address, section, article, blockquote, body";

// Text around a regex match, used by rule.validate() in rule.js:
//   before: up to 60 characters before the match in the same block
//   label:  text of the previous sibling block (e.g. the label cell or <dt>)
//   header: the column header if the match is inside a table cell
// The block/label/header lookups are the same for every match in a text
// node, so they are computed once per node per scan.
let nodeContextCache = new WeakMap();
let headerRowCache = new WeakMap();

// First row of the table made only of <th> cells (checks the first 5 rows).
function getHeaderRow(table) {
    if (headerRowCache.has(table)) return headerRowCache.get(table);
    let headerRow = null;
    const rows = table.rows;
    for (let i = 0; i < rows.length && i < 5; i++) {
        const cells = rows[i].cells;
        if (cells.length > 0 && [...cells].every((c) => c.tagName === "TH")) {
            headerRow = rows[i];
            break;
        }
    }
    headerRowCache.set(table, headerRow);
    return headerRow;
}

function getNodeContext(textNode) {
    if (nodeContextCache.has(textNode)) return nodeContextCache.get(textNode);

    const parent = textNode.parentElement;
    const block = parent?.closest(BLOCK_SELECTOR) || parent;
    const info = { blockText: "", nodeStart: 0, label: "", header: "" };

    if (block) {
        // Where this text node starts inside block.textContent
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        let current;
        let position = 0;
        while ((current = walker.nextNode()) && current !== textNode) {
            position += current.textContent.length;
        }
        info.nodeStart = position;
        info.blockText = block.textContent.toLowerCase();

        const previous = block.previousElementSibling;
        if (previous) {
            info.label = previous.textContent.trim().slice(0, 60).toLowerCase();
        }

        const cell = parent.closest("td, th");
        const table = cell?.closest("table");
        if (table) {
            const headerRow = getHeaderRow(table);
            if (headerRow && headerRow !== cell.parentElement) {
                const headerCell = headerRow.cells[cell.cellIndex];
                if (headerCell) info.header = headerCell.textContent.trim().toLowerCase();
            }
        }
    }

    nodeContextCache.set(textNode, info);
    return info;
}

function getMatchContext(textNode, offsetInNode, length) {
    const info = getNodeContext(textNode);
    const position = info.nodeStart + offsetInNode;
    return {
        before: info.blockText.slice(Math.max(0, position - 60), position),
        after: info.blockText.slice(position + length, position + length + 30),
        label: info.label,
        header: info.header
    };
}

// A <th> whose row has only <th> cells is a column header, so its values
// are the cells below it, not the next cell in the same row.
function isColumnHeader(cell) {
    if (!cell || cell.tagName !== "TH") return false;
    const row = cell.parentElement;
    return [...row.children].every((c) => c.tagName === "TH");
}

function columnValues(headerCell) {
    const table = headerCell.closest("table");
    const headerRow = headerCell.parentElement;
    const values = [];
    if (!table) return values;
    let afterHeader = false;
    for (const row of table.rows) {
        if (row === headerRow) {
            afterHeader = true;
            continue;
        }
        if (!afterHeader) continue;
        const cell = row.cells[headerCell.cellIndex];
        if (cell && cell.tagName === "TD") values.push(cell);
    }
    return values;
}

// Is this text one of the label keywords (so not a value)?
function normalizeLabel(text) {
    return (text || "")
        .trim()
        .toLowerCase()
        .replace(/['’]/g, "")
        .replace(/[:*]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

let allLabelKeywords = null;

function isLabelText(text) {
    if (!allLabelKeywords) {
        allLabelKeywords = new Set(
            globalThis.CONTEXT_DETECTION_RULES.flatMap((rule) =>
                rule.keywords.map(normalizeLabel)
            )
        );
    }
    return allLabelKeywords.has(normalizeLabel(text));
}

// Text written right after the label inside the same parent, e.g.
// <div><strong>Current address:</strong> 20, Orchid Lane</div>
function inlineValueNodes(label) {
    const nodes = [];
    let sibling = label.nextSibling;
    while (sibling) {
        if (sibling.nodeType === Node.TEXT_NODE) {
            if (sibling.textContent.replace(/^[\s:\-–]+/, "").trim()) {
                nodes.push(sibling);
            }
        } else if (sibling.nodeType === Node.ELEMENT_NODE) {
            break; // stop at the next element (another label, a badge, ...)
        }
        sibling = sibling.nextSibling;
    }
    return nodes;
}

// Finds the value for a label by where things are on screen: the
// closest piece of text to the right of the label on the same line, or
// just below it. Returns null if the page has no layout (e.g. in tests).
function findValueByLayout(label) {
    const labelRect = label.getBoundingClientRect();
    if (!labelRect.width && !labelRect.height) return null;

    const maxBelow = Math.max(40, labelRect.height * 2.5);
    let container = label.parentElement;
    let best = null;
    let bestScore = Infinity;

    // Start with the label's parent and widen the search (up to 3 levels)
    // while nothing close has been found, e.g. when the label's own row
    // only holds a badge and the value sits in the next row of the card.
    for (let level = 0; container && container !== document.body && level < 3; level++) {

        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
            const text = node.textContent.trim();
            if (!text || text.length > 150) continue;
            if (label.contains(node)) continue;

            const parent = node.parentElement;
            if (!parent || parent.contains(label)) continue;
            if (["SCRIPT", "STYLE", "OPTION"].includes(parent.tagName)) continue;
            if (isLabelText(text)) continue;

            const range = document.createRange();
            range.selectNodeContents(node);
            const r = range.getBoundingClientRect();
            if (!r.width || !r.height) continue;

            let score = Infinity;

            const sameLine = r.top < labelRect.bottom && r.bottom > labelRect.top;
            if (sameLine && r.left >= labelRect.right - 1) {
                score = r.left - labelRect.right;
            }

            const below = r.top >= labelRect.bottom - 2 &&
                r.top - labelRect.bottom <= maxBelow &&
                r.left <= labelRect.right &&
                r.right >= labelRect.left - 20;
            if (below) {
                score = Math.min(score, r.top - labelRect.bottom);
            }

            if (score < bestScore) {
                bestScore = score;
                best = parent;
            }
        }

        if (best && bestScore <= maxBelow) return best;
        container = container.parentElement;
    }

    return best;
}

function detectContextualData() {

    const sensitiveElements = [];

    globalThis.CONTEXT_DETECTION_RULES.forEach((rule) => {

        const walker = document.createTreeWalker(
            document.body,
            NodeFilter.SHOW_ELEMENT
        );

        let element;

        while ((element = walker.nextNode())) {
            if (element.children.length > 0){
                continue;
            }

            const elementText = element.textContent
                .trim()
                .toLowerCase()
                .replace(/['’]/g, "")
                .replace(/[:*]/g, "")
                .replace(/\s+/g, " ");

            const labelMatches = rule.keywords.some((keyword) => {

                const normalizedKeyword = keyword
                    .toLowerCase()
                    .replace(/['’]/g, "")
                    .replace(/[:*]/g, "")
                    .replace(/\s+/g, " ")
                    .trim();

                return elementText === normalizedKeyword;
            });

            if (!labelMatches) continue;

            // Column header (e.g. "Student Name" at the top of a table):
            // every cell below it is a value.
            const headerCell = element.closest("th");
            if (isColumnHeader(headerCell)) {
                columnValues(headerCell).forEach((cell) => {
                    sensitiveElements.push({
                        category: rule.category,
                        element: cell,
                        type: "context"
                    });
                });
                continue;
            }

            // Label and value in the same line: "<b>Guardian name:</b> Tara Bose"
            if (rule.relationship !== "next-cell") {
                const inlineNodes = inlineValueNodes(element);
                if (inlineNodes.length) {
                    inlineNodes.forEach((node) => {
                        sensitiveElements.push({
                            category: rule.category,
                            type: "text",
                            tag: node.parentElement?.tagName,
                            element: node.parentElement,
                            textNode: node,
                            matchedText: node.textContent.trim()
                        });
                    });
                    continue;
                }
            }

            let valueElement = null;

            // Use the page layout: the nearest text to the right of the
            // label or just below it (works for cards, forms, <dl> lists...)
            if (rule.relationship !== "next-cell") {
                valueElement = findValueByLayout(element);
            }

            if (!valueElement && rule.relationship === "next-cell") {

                const cell = element.closest("td, th");

                if (cell) {
                    valueElement = cell.nextElementSibling;
                }
            }
            else if (!valueElement && rule.relationship === "next-element") {

                valueElement = element.nextElementSibling;
            }
            else if (!valueElement && rule.relationship === "next-cell-or-container") {
                const cell = element.closest("td, th");

                if (cell) {
                    valueElement = cell.nextElementSibling;
                }
                else {
                    const parent = element.parentElement;

                    if (parent) {
                        valueElement = parent.nextElementSibling;
                    }
                }
            }

            if (!valueElement) continue;

            sensitiveElements.push({
                category: rule.category,
                element: valueElement,
                type: "context"
            });

        }
    });

    return sensitiveElements;
}

function redactSensitiveInfo(results) {

    const textMatches = new Map();

    results.forEach((item) => {

        const element = item.element;

       
        if (
            element &&
            ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName)
        ) {
            if (!originalInputMap.has(element)) {
                originalInputMap.set(element, element.value);
            }

            element.value = "[REDACTED]";
            return;
        }

        if (item.type === "context") {
            if (!element || !element.isConnected) return;
            if (!originalContextMap.has(element)) {
                originalContextMap.set(element, element.innerHTML);
            }
            element.textContent = "[REDACTED]";
            return;
        }
        
        const node = item.textNode;

        if (!node || !node.textContent) return;

        if (!textMatches.has(node)) {
            textMatches.set(node, []);
        }

        textMatches.get(node).push(item.matchedText);

    });

    
    textMatches.forEach((matches, node) => {

        if (!originalTextMap.has(node)) {
            originalTextMap.set(node, node.textContent);
        }

        const originalText = originalTextMap.get(node);

        const uniqueMatches = [...new Set(matches)]
            .filter(Boolean)
            .sort((a, b) => b.length - a.length);

        if (uniqueMatches.length === 0) return;

        const escapedMatches = uniqueMatches.map((value) => {
            return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        });

        const pattern = new RegExp(
            escapedMatches.join("|"),
            "g"
        );

        node.textContent = originalText.replace(
            pattern,
            "[REDACTED]"
        );

    });

}

function restoreOriginalText() {
    originalTextMap.forEach((originalText, node) => {
        if (node && node.isConnected){
            node.textContent = originalText;
        }
    });
    originalTextMap.clear();

    originalContextMap.forEach((originalHTML, element) => {
        if (element && element.isConnected) {
            element.innerHTML = originalHTML;
        }
    });
    originalContextMap.clear();

    originalInputMap.forEach((originalValue, input) => {
        if (input && input.isConnected) {
            input.value = originalValue;
        }
    });
    originalInputMap.clear();
}


// --------------------------------------------------
// SCREENSHOT BOXES
// --------------------------------------------------

const PLACEHOLDER = "[REDACTED]";

// Visible rectangles (viewport coordinates) of everything currently
// redacted in this frame. Measured AFTER redaction, so the boxes match
// the page the screenshot will show.
function measureRedactions() {
    const rects = [];

    const addRect = (r) => {
        if (r.width > 0 && r.height > 0) {
            rects.push({ x: r.left, y: r.top, width: r.width, height: r.height });
        }
    };

    // Text nodes: one box per "[REDACTED]" inside the node (not the whole paragraph)
    originalTextMap.forEach((_, node) => {
        if (!node.isConnected) return;
        const text = node.textContent;
        let index = text.indexOf(PLACEHOLDER);
        while (index !== -1) {
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, index + PLACEHOLDER.length);
            [...range.getClientRects()].forEach(addRect);
            index = text.indexOf(PLACEHOLDER, index + PLACEHOLDER.length);
        }
    });

    // Context values (whole element replaced): box the text inside it
    originalContextMap.forEach((_, element) => {
        if (!element.isConnected) return;
        const range = document.createRange();
        range.selectNodeContents(element);
        const lineRects = [...range.getClientRects()];
        if (lineRects.length) lineRects.forEach(addRect);
        else addRect(element.getBoundingClientRect());
    });

    // Inputs: the whole field
    originalInputMap.forEach((_, input) => {
        if (input.isConnected) addRect(input.getBoundingClientRect());
    });

    // Keep only what is inside this frame's viewport
    const width = window.innerWidth;
    const height = window.innerHeight;
    const visible = [];
    let offscreen = 0;

    rects.forEach((r) => {
        const x1 = Math.max(0, r.x);
        const y1 = Math.max(0, r.y);
        const x2 = Math.min(width, r.x + r.width);
        const y2 = Math.min(height, r.y + r.height);
        if (x2 > x1 && y2 > y1) {
            visible.push({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
        } else {
            offscreen++;
        }
    });

    return { boxes: visible, offscreen };
}

// Wait until the browser has painted the redacted page.
function afterNextPaint() {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, 150);
        requestAnimationFrame(() =>
            requestAnimationFrame(() => {
                clearTimeout(timer);
                resolve();
            })
        );
    });
}

// --------------------------------------------------
// IFRAME POSITION
// A frame cannot see where it sits in the top page, so it asks its
// parent frame (whose content script finds the <iframe> element),
// recursively up to the top.
// --------------------------------------------------

const FRAME_MESSAGE = "__privacy_agent_frame_offset__";

window.addEventListener("message", async (event) => {
    const data = event.data;
    if (!data || data[FRAME_MESSAGE] !== "request") return;

    const frameElement = [...document.querySelectorAll("iframe, frame")]
        .find((f) => f.contentWindow === event.source);
    if (!frameElement) return;

    const rect = frameElement.getBoundingClientRect();
    const style = getComputedStyle(frameElement);
    const x = rect.left + frameElement.clientLeft + parseFloat(style.paddingLeft || 0);
    const y = rect.top + frameElement.clientTop + parseFloat(style.paddingTop || 0);

    const ownOffset = await getFrameOffset();

    event.source.postMessage({
        [FRAME_MESSAGE]: "response",
        id: data.id,
        offset: ownOffset ? { x: ownOffset.x + x, y: ownOffset.y + y } : null
    }, "*");
});

// Offset of this frame's viewport inside the top page's viewport,
// or null if it could not be found.
function getFrameOffset() {
    if (window === window.top) return Promise.resolve({ x: 0, y: 0 });

    return new Promise((resolve) => {
        const id = Math.random().toString(36).slice(2);

        const onMessage = (event) => {
            const data = event.data;
            if (event.source !== window.parent) return;
            if (!data || data[FRAME_MESSAGE] !== "response" || data.id !== id) return;
            window.removeEventListener("message", onMessage);
            clearTimeout(timer);
            resolve(data.offset);
        };

        const timer = setTimeout(() => {
            window.removeEventListener("message", onMessage);
            resolve(null);
        }, 1000);

        window.addEventListener("message", onMessage);
        window.parent.postMessage({ [FRAME_MESSAGE]: "request", id }, "*");
    });
}


chrome.runtime.onMessage.addListener(
    (message, sender, sendResponse) => {

        // Step 1 (popup sends to every frame): find and redact.
        if (message.action === "SCAN_PAGE") {
            const results = scanPage();

            redactSensitiveInfo(results);

            sendResponse({
                total: results.length,
                results: results.map((item) => ({
                    category: item.category,
                    tag: item.tag || item.element?.tagName,
                    type: item.type
                }))
            });

            return true;
        }

        // Step 2 (after ALL frames are redacted): where are the redactions now?
        if (message.action === "MEASURE_REDACTIONS") {
            afterNextPaint()
                .then(() => {
                    const { boxes, offscreen } = measureRedactions();
                    return getFrameOffset().then((frameOffset) => ({
                        boxes,
                        offscreen,
                        frameOffset,
                        viewport: {
                            width: window.innerWidth,
                            height: window.innerHeight
                        }
                    }));
                })
                .then(sendResponse);

            return true;
        }

        if (message.action === "RESTORE_PAGE") {
            restoreOriginalText();
            sendResponse({ success: true });
            return true;
        }
    }
);
