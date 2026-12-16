// What the pointer is on, for the page's tooltips: they show only while the pointer is on what they belong to (a mouse or
// pen resting on it, a finger's long press), never because it has the focus (ASM-68). Browsers show an interest invoker's
// hint (popover="hint": an IconButton's name, a head button's word) when its control gets the focus too: Tab, a click that
// leaves the focus on it, a dialog that focuses its close button, a script. That interest is refused here, for every hint
// of the page at once, so no part asks for it on its own. The control keeps its name (aria-label) for assistive tech: only
// the picture of the hint goes.

/** The element the pointer is on now (the innermost), or null while it is outside the page. A finger's stays on what it
 *  last touched: a long press gains its interest as the finger lifts (the interestfor polyfill). */
let under: Element | null = null;

/** Is the pointer on `el` or on something inside it now? */
export function pointerOn(el: Element): boolean {
  return under !== null && el.contains(under);
}

/** The interest an InterestEvent asks for comes from `source`, the control that points at the hint. */
type InterestEvent = Event & { source?: Element | null };

/** Follows the pointer over `doc` and refuses every interest whose control the pointer is not on. Once per document. */
export function hintsOnHoverOnly(doc: Document) {
  doc.addEventListener("pointerover", (e) => {
    under = e.target instanceof Element ? e.target : null;
  }, true);
  doc.addEventListener("pointerout", (e) => {
    // the mouse left the window: it is on nothing of the page
    if (e.relatedTarget === null && e.pointerType === "mouse") under = null;
  }, true);
  // capture: the event goes to the hint and does not bubble; the document sees it on its way down
  doc.addEventListener("interest", (e) => {
    const source = (e as InterestEvent).source;
    if (!source || !pointerOn(source)) e.preventDefault();
  }, true);
}
