import "./vendor/foliate-js/view.js";
import * as CFI from "./vendor/foliate-js/epubcfi.js";
import * as store from "./journal-store.js";
import { UNFILED, copyText, dismissLoweredJournal, filingDismissed, initJournals, journalOverReader, lastStyle, lowerJournal, mountFilingTool, mountJournalsTool, mountNoteTool, mountStyleTool, mountTagTool, openJournal, quoteHtml, raiseJournal, renderShelf } from "./journal.js";

const $ = (sel) => document.querySelector(sel);

const els = {
  openDownload: $("#open-download"), downloadModal: $("#download-modal"),
  refreshLibrary: $("#refresh-library"),
  ircQuery: $("#irc-query"), ircSearch: $("#irc-search"), ircLog: $("#irc-log"), ircResults: $("#irc-results"), stagingResults: $("#staging-results"), addIcon: $("#add-icon"),
  ircStop: $("#irc-stop"),
  uploadFiles: $("#upload-files"), uploadChoose: $("#upload-choose"), uploadStatus: $("#upload-status"),
  replacedBar: $("#replaced-bar"), replacedLabel: $("#replaced-label"), replacedBack: $("#replaced-back"), replacedKeep: $("#replaced-keep"),
  segClub: $("#seg-club"), paneClub: $("#pane-club"), clubEmpty: $("#club-empty"), clubOffers: $("#club-offers"),
  segShared: $("#seg-shared"), paneShared: $("#pane-shared"), sharedOff: $("#shared-off"), sharedOn: $("#shared-on"), sharedList: $("#shared-list"), sharedSearch: $("#shared-search"), sharedCount: $("#shared-count"), sharedResults: $("#shared-results"), sharedStop: $("#shared-stop"), sharedProblem: $("#shared-problem"),
  bookActionPrivate: $("#book-action-private"), bookActionPrivateSeries: $("#book-action-private-series"),
  segAdd: $("#seg-add"), segStaging: $("#seg-staging"), paneAdd: $("#pane-add"), paneStaging: $("#pane-staging"),
  library: $("#library"), librarySection: $("#library-section"), inprogress: $("#inprogress"), inprogressSection: $("#inprogress-section"), finished: $("#finished"), finishedSection: $("#finished-section"),
  flatSection: $("#flat-section"), flatResults: $("#flat-results"), resultsHead: $("#results-head"), resultsClear: $("#results-clear"), shelvesToggle: $("#shelves-toggle"),
  appUpdate: $("#app-update"), appUpdateMessage: $("#app-update-message"), appUpdateApply: $("#app-update-apply"), appUpdateDismiss: $("#app-update-dismiss"),
  syncNotice: $("#sync-notice"), syncNoticeMessage: $("#sync-notice-message"), syncNoticeRetry: $("#sync-notice-retry"),
  recoveryNotice: $("#recovery-notice"), recoveryNoticeMessage: $("#recovery-notice-message"), recoveryNoticeDismiss: $("#recovery-notice-dismiss"),
  readerUnsaved: $("#reader-unsaved"),
  openMenu: $("#open-menu"), drawer: $("#drawer"), libSearch: $("#lib-search"), viewToggle: $("#view-toggle"), sortToggle: $("#sort-toggle"), sortDir: $("#sort-dir"), filterAuthor: $("#filter-author"), filterSeries: $("#filter-series"), clearFilters: $("#clear-filters"), libFont: $("#lib-font"),
  bookActionsModal: $("#book-actions-modal"), bookActionsTitle: $("#book-actions-title"), bookActionReset: $("#book-action-reset"), bookActionNotReading: $("#book-action-not-reading"), bookActionDevice: $("#book-action-device"), bookActionDelete: $("#book-action-delete"),
  clubPageReaders: $("#club-page-readers"),
  reader: $("#reader"), viewer: $("#epub-viewer"), readerLoading: $("#reader-loading"), readerClose: $("#reader-close"), tocView: $("#toc-view"), tocList: $("#toc-list"), tocLocation: $("#toc-location"), tocBack: $("#toc-back"), tocToggle: $("#toc-toggle"), tocContentsTab: $("#toc-contents-tab"), tocBookmarksTab: $("#toc-bookmarks-tab"), bookmarksList: $("#bookmarks-list"), bookmarkToggle: $("#bookmark-toggle"), readerTheme: $("#reader-theme"), readerFullscreen: $("#reader-fullscreen"), readerSpread: $("#reader-spread"), readerColumns: $("#reader-columns"), readerProgressToggle: $("#reader-progress-toggle"), readerProgress: $("#reader-progress"), readerProgressTrack: $("#reader-progress-track"), readerProgressFill: $("#reader-progress-fill"), readerProgressSegments: $("#reader-progress-segments"), readerProgressLabel: $("#reader-progress-label"), readerProgressCycle: $("#reader-progress-cycle"), sizeToggle: $("#reader-size"), readerFonts: $("#reader-fonts"), readerRefresh: $("#reader-refresh"), readerRefreshPanel: $("#reader-refresh-panel"), readerRefreshSlider: $("#reader-refresh-slider"), readerRefreshValue: $("#reader-refresh-value"), readerCollapse: $("#reader-collapse"), dictPopover: $("#dict-popover"), passageSheet: $("#passage-sheet"), tocPassagesTab: $("#toc-passages-tab"), passagesPanel: $("#passages-panel"), passagesList: $("#passages-list"), passagesScopeBook: $("#passages-scope-book"), passagesScopeJournal: $("#passages-scope-journal"), passagesSearch: $("#passages-search"), passagesTag: $("#passages-tag"), visitBar: $("#visit-bar"), visitLabel: $("#visit-label"), visitBack: $("#visit-back"), visitPlace: $("#visit-place"), hitLeft: $("#reader-hit-left"), hitCenter: $("#reader-hit-center"), hitRight: $("#reader-hit-right"), hitBack: $("#reader-hit-back"), hitMenu: $("#reader-hit-menu"),
};

let progress = { books: {}, bookmarks: {} };
let allBooks = [];
// Library browsing state. `view` (cover|table), `sort` and `dir` persist; the
// search box and the author/series filters are session-only (reset on reload)
// so reopening the app always shows the whole library.
let libView = JSON.parse(localStorage.getItem("ebook-library.libview") || '{"view":"cover","sort":"series","dir":"asc"}');
// "series" is the default; sanitize any stale stored values.
if (!["series", "title", "author", "genre", "added"].includes(libView.sort)) libView.sort = "series";
if (libView.view !== "table") libView.view = "cover";
if (libView.dir !== "desc") libView.dir = "asc";
// Open shelves are the default; folding ones are each device's own choice.
if (libView.shelves !== "folding") libView.shelves = "open";
// Which folding shelves are unfolded, as "sort:name". They all start closed.
let openShelves = new Set();
try { openShelves = new Set(JSON.parse(localStorage.getItem("ebook-library.open-shelves") || "[]")); } catch {}
let libSearch = "";
let libFilter = { author: "", series: "" };
let currentBook = null;
let bookActionsBook = null;
let bookActionsMode = "maintenance";
let readerView = null;
// Dictionary popover state: `dictReqId` invalidates stale async lookups,
// `dictDebounce` coalesces the rapid selectionchange events of a drag-select.
let dictReqId = 0;
let dictDebounce = null;
// The text selected in the book and not yet acted on: { doc, index, range,
// text, savedId, fraction, held }. Kept from the moment a selection settles,
// so Save and the annotation bar act on what was selected even if the tap on
// them disturbs the selection. `held` says it is the reader's own selection
// rather than the page's (see wireReaderInput), `fraction` how far through the
// book it began.
let pendingSelection = null;
// The range the reader is showing as selected in place of the page's own
// selection: { set, range }, a highlight it was added to.
let heldTint = null;
// A press on the page still in progress: { doc, at }. The page drops its
// selection the moment a mouse goes down, before the reader knows whether that
// was a tap on a word.
let pressed = null;
// Where the chapter strip was scrolled to when the page last came to rest
// (see keepThePage). Null while the reader is on its way to another page.
let settledStart = null;
// The annotation sheet: { mode: "new" } while it offers to mark a fresh
// selection; { mode: "view", id } for a passage made earlier, which is shown
// with the way to its journal rather than opened for editing; { mode: "edit",
// id, tool, handle, notice, then } with the editing tools.
let passageSheet = null;
// Where on the screen the text an open sheet is about sits: { top, bottom } in
// the reader's own coordinates. The sheet docks at whichever edge leaves it in
// view. Null when nothing on this page is being marked.
let sheetSpan = null;
// True while the selection is a passage being carried over a page turn: it
// starts on a page already left behind, and its end is chosen on the one now
// showing.
let carrying = false;
// True only while the reader itself is turning the page (see ownPageTurns).
let turningPage = false;
// Where each passage is drawn in the loaded section, for telling a tap on a
// mark from a tap on the page: passage id -> { doc, rects }.
const markRects = new Map();
// What has been handed to foliate to draw: passage id -> { cfi, sig }.
const drawnMarks = new Map();
// A visit: a book opened at a passage from a journal. Nothing about it is
// saved, so the reader's place and finished status are untouched.
// { passage, fromBook, viaJournal, returnCfi } where fromBook is the book that
// was being read when the journal was consulted from inside the reader (null
// from the journal on the home page), and viaJournal says that was the journal
// view opened over the page rather than the reader's Passages tab. returnCfi
// is set when the passage is in the very book being read: the page to go back
// to, since there is no other book to reopen.
let visit = null;
let passagesScope = "book";
let passagesPolling = false;
let currentLocation = { fraction: 0, tocHref: null, cfi: null, label: "Bookmark", sectionIndex: 0, timeSection: null, timeTotal: null };
// Cumulative book fraction at each spine section boundary, straight from
// foliate. Chapters are derived from these (see buildChapterModel); the book bar
// segments are built from the chapters. Both are rebuilt once per book.
let sectionFractions = [];
// One entry per chapter: { tocItem, firstSection, lastSection, start, end },
// where start/end are book fractions. See buildChapterModel.
let chapters = [];
// Whole-book reading estimate in minutes, used to derive time left in a chapter.
let bookMinutes = 0;
let progressSegments = [];
let tocTab = "contents";
let bookmarkSaving = false;
// Guards progress saving: stays false during open/restore so the transient
// relocations fired before the book reaches its saved position can't overwrite
// real progress with a near-zero fraction.
let readerReady = false;
// The jump to a newer place that is under way, if any (see resyncReaderTo).
let catchingUp = null;
let lastRelocateMarker = null;
let pageTurnsSinceRefresh = 0;
let refreshFlashTimer = null;
// The server's `last_opened` token each book is synced to. Keeping this per book
// lets an in-flight save finish safely even if the reader opens another book.
const progressBases = new Map();
// Book id -> the CFIs this session has written for it. A resync exists to catch
// up to another device; when the position handed back is one we wrote ourselves
// there is nothing to catch up to, and jumping to it drags the reader backwards.
// Only writes a backend might still be echoing back can matter, and it is never
// more than a handful behind, so this keeps a short window rather than growing
// for the whole of a long reading session.
const ownWrites = new Map();
const OWN_WRITE_MEMORY = 50;
function noteOwnWrite(bookId, cfi) {
  if (!cfi) return;
  let seen = ownWrites.get(bookId);
  if (!seen) ownWrites.set(bookId, (seen = new Set()));
  // Re-inserting moves a repeated CFI back to the end of the eviction order.
  seen.delete(cfi);
  seen.add(cfi);
  for (const oldest of seen) {
    if (seen.size <= OWN_WRITE_MEMORY) break;
    seen.delete(oldest);
  }
}
function isOwnWrite(bookId, cfi) {
  return !!cfi && !!ownWrites.get(bookId)?.has(cfi);
}
// Relocate events can arrive faster than their requests complete. Event
// listeners are not awaited by the browser, so serialize saves to prevent an
// older page request from reaching the server after a newer page request.
let progressSaveChain = Promise.resolve();
let readerSettings = JSON.parse(localStorage.getItem("ebook-library.reader") || '{"theme":"light","fontScale":1,"columns":true,"progress":true,"progressMode":0,"refreshEvery":0}');

// ---- Fonts -------------------------------------------------------------
// Curated reading fonts, served from /vendor/fonts. `stack` is the CSS
// font-family value; `face` is the @font-face CSS injected into both the app
// document (for the UI) and the reader iframe (which can't see style.css).
const SYSTEM_STACK = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
const FONTS = [
  { id: "literata", label: "Literata", stack: "Literata,Georgia,serif",
    face: '@font-face{font-family:Literata;src:url("/vendor/fonts/Literata-Variable.ttf");font-weight:200 900}@font-face{font-family:Literata;src:url("/vendor/fonts/Literata-Italic.ttf");font-weight:200 900;font-style:italic}' },
  { id: "vollkorn", label: "Vollkorn", stack: "Vollkorn,Georgia,serif",
    face: '@font-face{font-family:Vollkorn;src:url("/vendor/fonts/Vollkorn-Variable.ttf");font-weight:400 900}@font-face{font-family:Vollkorn;src:url("/vendor/fonts/Vollkorn-Italic.ttf");font-weight:400 900;font-style:italic}' },
  { id: "atkinson", label: "Atkinson Hyperlegible", stack: '"Atkinson Hyperlegible",' + SYSTEM_STACK,
    face: '@font-face{font-family:"Atkinson Hyperlegible";src:url("/vendor/fonts/AtkinsonHyperlegible-Regular.ttf")}@font-face{font-family:"Atkinson Hyperlegible";src:url("/vendor/fonts/AtkinsonHyperlegible-Bold.ttf");font-weight:700}@font-face{font-family:"Atkinson Hyperlegible";src:url("/vendor/fonts/AtkinsonHyperlegible-Italic.ttf");font-style:italic}@font-face{font-family:"Atkinson Hyperlegible";src:url("/vendor/fonts/AtkinsonHyperlegible-BoldItalic.ttf");font-weight:700;font-style:italic}' },
  { id: "nunito", label: "Nunito", stack: "Nunito," + SYSTEM_STACK,
    face: '@font-face{font-family:Nunito;src:url("/vendor/fonts/Nunito-Variable.ttf");font-weight:200 1000}@font-face{font-family:Nunito;src:url("/vendor/fonts/Nunito-Italic.ttf");font-weight:200 1000;font-style:italic}' },
  { id: "system", label: "System default", stack: SYSTEM_STACK, face: "" },
];
const FONT_BY_ID = Object.fromEntries(FONTS.map((f) => [f.id, f]));
function fontById(id, fallback) { return FONT_BY_ID[id] || FONT_BY_ID[fallback]; }
if (!FONT_BY_ID[readerSettings.font]) readerSettings.font = "literata";

// Declare every @font-face in the app document. This does NOT change the app
// chrome (nothing there references these families — the UI keeps the system
// font); it only (1) lets ensureFontAdvance measure the real glyph advance for
// correct sizing, (2) warms the browser cache so the reader iframe paints the
// chosen face immediately instead of a fallback (foliate's paginator doesn't
// reliably repaint when a font finishes loading after the first render), and
// (3) lets the font picker preview each option in its own face.
(function declareFontFaces() {
  const s = document.createElement("style");
  s.textContent = FONTS.map((f) => f.face).join("");
  document.head.appendChild(s);
})();

// The reading font applies only to book content in the reader (not the app
// chrome). The face is injected into the foliate iframe by applyReaderTheme.
function currentReaderFont() { return fontById(readerSettings.font, "literata"); }

// Typography is automatic: a base font size is derived from a target measure
// (characters per line) anchored on the 65-cpl ideal, then the reader's own
// progressive scaling and the user's `fontScale` (the +/- stepper) adjust it.
// The `columns` toggle decides how the column itself is sized: when constrained
// we cap it with a max width (like a print page); when unconstrained the column
// fills the view minus 2rem of device padding, so the font scales up to the
// screen. Either way the font is solved from the *actual* rendered column
// width, so the measure stays sensible at any size the reader dials in.
const READER_BASE_CPL = 65;       // ideal characters/line at fontScale 1.0
const FONT_SCALE_STEP = 1.08;     // each +/- press changes the type ~8%
const FONT_SCALE_MIN = 0.6;       // clamp: smallest the stepper can reach
const FONT_SCALE_MAX = 2.0;       // clamp: largest the stepper can reach
const READER_LINE_HEIGHT = 1.5;   // 150%
const PREV_ZONE_FRAC = 0.15;      // left share of the screen that turns back
const TAP_SLOP_PX = 12;           // a finger that drifts less than this has not moved
// Android's long press comes due at 400ms unless the device says otherwise. A
// press on the page that lasts that long was an attempt to select, not a tap,
// and a finger still down at that point is holding, not swiping.
const TAP_MAX_MS = 400;
const HOLD_MS = 400;
const READER_GAP_PCT = 6;         // side padding (% of view) when constrained
const READER_MARGIN_PX = 40;      // top/bottom padding when constrained
const READER_MAX_INLINE = 720;    // max column width (px) when constrained
const READER_PAD_REM = 2;         // device padding (rem) when unconstrained
const SPREAD_MIN_WIDTH = 640;     // two readable pages, not two phone slivers
// Progressive scaling. A fixed cpl makes type scale straight-line with column
// width, so narrow screens get tiny text. Instead we ease the cpl target down
// as the column narrows: the factor is 1 at/above READER_WIDTH_FULL (large
// screens unchanged) and bottoms out at READER_SCALE_MIN at/below
// READER_WIDTH_MIN, interpolating between — so the font grows sub-linearly.
const READER_WIDTH_FULL = 670;    // column px at/above which the cpl is unmodified
const READER_WIDTH_MIN = 520;     // column px at/below which the cpl is eased most
const READER_SCALE_MIN = 0.72;    // floor as a fraction of the cpl target (~+39% type)
// Representative English prose; only its average character advance matters.
const MEASURE_SAMPLE = "In a fluid layout, browser width and typographic measure are linked: the wider the viewport, the more characters appear on each line of text.";
const fontAdvanceCache = {};      // per-font average glyph advance as a fraction of the em
let readerResizeTimer = null;
// Theme toggle shows the CURRENT mode: sun in light mode, moon in dark mode.
const SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>';
const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>';
// Enter/exit fullscreen glyphs for the reader's fullscreen toggle.
const FS_ENTER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M3 16v3a2 2 0 0 0 2 2h3" /></svg>';
const FS_EXIT_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3M16 3v3a2 2 0 0 0 2 2h3M21 16h-3a2 2 0 0 0-2 2v3M3 16h3a2 2 0 0 1 2 2v3" /></svg>';
// Column-constraint toggle. "On" (constrained) shows text framed by side
// margins; "off" (full) shows text spanning edge to edge.
const COLUMNS_ON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16M20 4v16" /><path d="M9 8h6M9 12h6M9 16h6" /></svg>';
const COLUMNS_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h18M3 12h18M3 16h18" /></svg>';
const SPREAD_ON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v15" /><path d="M12 7c-2-1.3-4.7-1.7-8-1.2v13c3.3-.5 6-.1 8 1.2" /><path d="M12 7c2-1.3 4.7-1.7 8-1.2v13c-3.3-.5-6-.1-8 1.2" /></svg>';
const SPREAD_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h14v16H5z" /><path d="M9 8h6M9 12h6M9 16h4" /></svg>';
// Reading-progress toggle. "On" shows a part-filled bar; "off" an empty one.
const PROGRESS_ON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="10" width="18" height="4" rx="2" /><path d="M6 12h5" stroke-width="3" /></svg>';
const PROGRESS_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="10" width="18" height="4" rx="2" /></svg>';
// The detail cycle a bottom-right tap steps through while progress is on. The
// toolbar button still switches the whole readout on and off; turning it off
// rewinds the cycle so it always resumes at the plain chapter bar.
// `scope`: which bar is drawn. `label`: what (if anything) is written above it.
const PROGRESS_MODES = [
  { scope: "chapter", label: "none", name: "chapter bar" },
  { scope: "chapter", label: "percent", name: "chapter bar + percent" },
  { scope: "chapter", label: "time", name: "chapter bar + time left" },
  { scope: "book", label: "none", name: "book bar" },
  { scope: "book", label: "percent", name: "book bar + percent" },
  { scope: "book", label: "time", name: "book bar + time left" },
];
if (!(readerSettings.fontScale > 0)) readerSettings.fontScale = 1;
readerSettings.fontScale = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, readerSettings.fontScale));
readerSettings.refreshEvery = Math.max(0, Math.min(25, Math.round(Number(readerSettings.refreshEvery) || 0)));

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (res.status === 401) { window.location.href = "/login"; return new Promise(() => {}); }
  if (!res.ok) {
    const text = await res.text();
    try {
      const data = JSON.parse(text);
      throw Object.assign(new Error(data.error || text || `HTTP ${res.status}`), { status: res.status, data });
    } catch (e) {
      if (e instanceof SyntaxError) throw Object.assign(new Error(text || `HTTP ${res.status}`), { status: res.status });
      throw e;
    }
  }
  return res.json();
}

function escapeHtml(s) { return String(s || "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function initials(title) { return String(title || "?").split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase(); }
function fmtPercent(v) { return `${Math.round((Number(v) || 0) * 100)}%`; }
function isNewerToken(candidate, base) {
  const candidateTime = Date.parse(candidate), baseTime = Date.parse(base);
  if (Number.isFinite(candidateTime) && Number.isFinite(baseTime)) return candidateTime > baseTime;
  return String(candidate) > String(base);
}
function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((startOfToday - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  const opts = d.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" };
  return d.toLocaleDateString(undefined, opts);
}

// ---- Places that must not get lost -----------------------------------------
// The last places the server gave us, for when it can't be reached: without
// them every started book would look unread.
const LAST_PROGRESS_KEY = "ebook-library.lastProgress";
// Book id -> a place the server hasn't confirmed: { cfi, percent, base, first,
// own }. Written before each save is sent and cleared by its answer, so a page
// read without a connection is still here after a reload. `own` is the CFIs
// sent since the last answer: a save can arrive and only its answer get lost.
// `at` is when it was read, on this device's clock.
const PENDING_PLACES_KEY = "ebook-library.pendingPlaces";
function readStored(key) {
  try { const value = JSON.parse(localStorage.getItem(key) || "{}"); return value && typeof value === "object" ? value : {}; } catch { return {}; }
}
function writeStored(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
let pendingPlaces = readStored(PENDING_PLACES_KEY);
// Places whose save has failed, as opposed to being on its way.
const unsavedPlaces = new Set(Object.keys(pendingPlaces));
let progressFailed = false;
function setPending(bookId, place) {
  if (place) pendingPlaces[bookId] = place;
  else { delete pendingPlaces[bookId]; unsavedPlaces.delete(bookId); }
  writeStored(PENDING_PLACES_KEY, pendingPlaces);
}
function updateUnsaved() {
  els.readerUnsaved?.classList.toggle("hidden", !(currentBook && unsavedPlaces.has(currentBook.id)));
  renderSyncNotice();
}
function rememberProgress() { writeStored(LAST_PROGRESS_KEY, { books: progress.books, bookmarks: progress.bookmarks }); }
// Places waiting to be sent are where the reader really is.
function overlayPending() {
  for (const [id, place] of Object.entries(pendingPlaces)) {
    const saved = progress.books[id] || {};
    progress.books[id] = { ...saved, cfi: place.cfi, percent: place.percent };
    // Read again since it was put aside (see isPaused).
    if (saved.not_reading && place.at > Date.parse(saved.not_reading)) progress.books[id].not_reading = false;
  }
}

// Returns whether the server answered. When it didn't, the places already on
// this device stay in use.
async function loadProgress() {
  await flushPlaces();
  try {
    const data = await api("/api/progress");
    progress = data && data.books ? { ...data, bookmarks: data.bookmarks || {} } : { books: {}, bookmarks: {} };
    progressFailed = false;
    rememberProgress();
  } catch {
    if (!Object.keys(progress.books).length) {
      const last = readStored(LAST_PROGRESS_KEY);
      progress = { books: last.books || {}, bookmarks: last.bookmarks || {} };
    }
    progressFailed = true;
  }
  overlayPending();
  updateUnsaved();
  return !progressFailed;
}

function bookProgress(book) { return progress.books[book.id] || {}; }
function isFinished(book) { return (book.percent || 0) >= 0.995; }
// `reading`: taken up by accepting an invitation, maybe not opened yet.
function isStarted(book) { return !isFinished(book) && ((book.percent || 0) > 0 || !!book.reading); }
// Put aside with "Not reading": started, but not In Progress until it is read
// again. Its place and bookmarks are kept.
function isPaused(book) { return isStarted(book) && !!book.not_reading; }
function isInProgress(book) { return isStarted(book) && !book.not_reading; }

async function saveBookProgress(book, cfi, percent) {
  progress.books[book.id] = { ...(progress.books[book.id] || {}), cfi, percent, last_opened: new Date().toISOString(), not_reading: false };
  // Record before sending: a write still in flight is exactly the one a backend
  // that is a step behind will echo back at us.
  noteOwnWrite(book.id, cfi);
  const waiting = pendingPlaces[book.id];
  setPending(book.id, { ...baseFor(book.id), cfi, percent, at: Date.now(), own: [...(waiting?.own || []), cfi].slice(-OWN_WRITE_MEMORY) });
  return queueSend(book.id);
}
// What this device last knew of the server's place, for the staleness check:
// the token it held; `first` when there was no place at all, so that one saved
// elsewhere since isn't replaced unseen; or neither, for a backend that keeps
// no tokens (see sendPlace).
function baseFor(bookId) {
  const base = progressBases.get(bookId);
  return { base: base || null, first: base === null };
}
function queueSend(bookId) {
  const send = () => sendPlace(bookId);
  progressSaveChain = progressSaveChain.then(send, send);
  return progressSaveChain;
}
// Try again with every place whose save failed.
async function flushPlaces() {
  if (!unsavedPlaces.size) return;
  await Promise.all([...unsavedPlaces].map(queueSend));
}
async function sendPlace(bookId, retried = false) {
  const place = pendingPlaces[bookId];
  if (!place) return;
  // The page may have turned while this was waiting its turn or in flight.
  const current = () => pendingPlaces[bookId] === place;
  // Tokens move on while saves queue up; use the newest one this session has.
  const known = progressBases.has(bookId) ? baseFor(bookId) : { base: place.base || null, first: !!place.first };
  // A place that couldn't be sent when it was read says how long it waited, so
  // that the server can tell which of two places was read last.
  if (unsavedPlaces.has(bookId) && place.at) known.age = (Date.now() - place.at) / 1000;
  const failed = () => { if (pendingPlaces[bookId]) unsavedPlaces.add(bookId); updateUnsaved(); };
  let res, data;
  try {
    res = await fetch("/api/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ book_id: bookId, cfi: place.cfi, percent: place.percent, ...known }),
    });
    if (res.status === 401) { failed(); window.location.href = "/login"; return; }
    data = await res.json().catch(() => null);
  } catch { failed(); return; }
  const entry = data && data.entry;
  if (res.status === 409 && entry) {
    progressBases.set(bookId, entry.last_opened || null);
    // The server holds a place this device sent and never heard back about.
    // Nothing newer is there, so carry on from it.
    if (!retried && (place.own || []).includes(entry.cfi) && entry.cfi !== place.cfi) return sendPlace(bookId, true);
    // Another device advanced past our baseline. Adopt its position instead
    // of overwriting it, and jump an open reader there.
    const own = isOwnWrite(bookId, entry.cfi);
    if (current() || !own) {
      setPending(bookId, null);
      progress.books[bookId] = entry;
      // Still on the old page: what it saves next has to be refused as well.
      if (currentBook?.id === bookId && !own && !(await resyncReaderTo(entry)) && currentBook?.id === bookId) {
        progressBases.set(bookId, known.base || (known.first ? null : undefined));
      }
      updateReplacedBar();
    }
    updateUnsaved();
    return;
  }
  if (!res.ok) { failed(); return; }
  // Accepting a write without returning the stored entry means this backend
  // isn't running the conflict protocol — the Android shell's offline proxy
  // queues the write and answers {ok, queued, synced}. Our token can then never
  // be refreshed, and a token that cannot be refreshed is worse than none: it
  // goes stale, and the real server starts rejecting every later write as a
  // conflict that never happened. Drop it and let last-writer-wins do its job.
  progressBases.set(bookId, entry ? entry.last_opened || undefined : undefined);
  unsavedPlaces.delete(bookId);
  if (current()) {
    setPending(bookId, null);
    if (entry) progress.books[bookId] = entry;
    rememberProgress();
    updateReplacedBar();
  }
  updateUnsaved();
}

// Jump the open reader to a server-authoritative position (after a stale-write
// rejection or a focus refresh). Returns whether it got there. foliate quietly
// ignores a jump asked for while a page is turning, which is just when a stale
// write is refused, so ask until it arrives. Until then the page on the screen
// is the old one: it isn't saved, and can't be turned.
function resyncReaderTo(entry) {
  if (!readerView || !readerReady || !entry) return Promise.resolve(false);
  // Waking up can ask twice, and a refused save once more.
  if (catchingUp?.cfi === entry.cfi && catchingUp?.percent === entry.percent) return catchingUp.done;
  const jump = catchingUp = { cfi: entry.cfi, percent: entry.percent };
  return jump.done = jumpTo(entry, jump);
}
async function jumpTo(entry, jump) {
  const targets = [entry.cfi, Number.isFinite(entry.percent) ? { fraction: entry.percent } : null].filter(Boolean);
  const view = readerView;
  let arrived = false;
  const note = (e) => { if (e.detail?.reason === "navigation") arrived = true; };
  try {
    for (const target of targets) {
      for (let tries = 0; tries < 10 && !arrived; tries++) {
        if (tries) await new Promise((resolve) => setTimeout(resolve, 100));
        if (view !== readerView || jump !== catchingUp) return false;
        // Only while asking: a page turned into the next chapter says the same.
        view.renderer.addEventListener("relocate", note);
        try { await view.goTo(target); } catch { break; } finally { view.renderer?.removeEventListener("relocate", note); }
      }
    }
  } finally {
    if (jump === catchingUp) catchingUp = null;
  }
  return arrived;
}

// The e-reader sends its place without knowing ours. When that moved the book
// backwards, the server keeps the place it replaced, and the reader offers it.
const REPLACED_ANSWERED_KEY = "ebook-library.replacedAnswered";
function replacedPlace() {
  const kept = currentBook && !visit ? progress.books[currentBook.id]?.replaced : null;
  if (!kept || readStored(REPLACED_ANSWERED_KEY)[currentBook.id] === kept.at) return null;
  return kept;
}
function updateReplacedBar() {
  const kept = replacedPlace(), percent = (value) => `${Math.round((value || 0) * 100)}%`;
  els.replacedBar.classList.toggle("hidden", !kept);
  if (kept) els.replacedLabel.textContent = `Your ${kept.by || "other device"} moved this book back from ${percent(kept.percent)}.`;
}
async function answerReplaced(goBack) {
  const kept = replacedPlace(), book = currentBook;
  if (!kept) return;
  writeStored(REPLACED_ANSWERED_KEY, { ...readStored(REPLACED_ANSWERED_KEY), [book.id]: kept.at });
  updateReplacedBar();
  if (goBack && await resyncReaderTo(kept)) await saveBookProgress(book, currentLocation.cfi, currentLocation.fraction);
  try { await api("/api/progress/replaced", { method: "POST", body: JSON.stringify({ book_id: book.id }) }); } catch {}
}
els.replacedBack.addEventListener("click", () => answerReplaced(true));
els.replacedKeep.addEventListener("click", () => answerReplaced(false));

// When this tab regains focus, another device may have moved ahead while it sat
// idle showing an old position. Pull the latest and catch up before the user can
// trigger a relocate that would save the stale spot.
async function refreshOpenReaderProgress() {
  // Coming back to the app is also when another device's highlights are most
  // likely to be waiting.
  store.sync();
  // A visit is deliberately somewhere other than the saved place.
  if (!currentBook || !readerView || !readerReady || visit) return;
  await flushPlaces();
  if (!currentBook) return;
  let entry, data;
  try { data = await api("/api/progress"); entry = data && data.books ? data.books[currentBook.id] : null; }
  catch { return; }
  progress.bookmarks ||= {};
  progress.bookmarks[currentBook.id] = data.bookmarks?.[currentBook.id] || [];
  if (!progress.bookmarks[currentBook.id].length) delete progress.bookmarks[currentBook.id];
  updateBookmarkButton();
  if (tocTab === "bookmarks") renderBookmarks();
  if (!entry || !entry.last_opened) return;
  const base = progressBases.get(currentBook.id);
  // A position this session wrote is not another device catching us up, however
  // new its timestamp looks — it is our own page turn coming back around.
  // Unless the e-reader sent it, which can be to a page this session was on.
  const jumped = !!entry.replaced && entry.replaced.at === entry.last_opened;
  // The app stamps a place it keeps offline itself, in nine decimals. That time
  // can be later than the newer place's, so any other answer counts.
  const newer = /\.\d{9}Z$/.test(base || "") ? entry.last_opened !== base : base && isNewerToken(entry.last_opened, base);
  if (newer && (jumped || !isOwnWrite(currentBook.id, entry.cfi))) {
    const id = currentBook.id;
    if (!(await resyncReaderTo(entry)) || currentBook?.id !== id) return;
    progress.books[id] = entry;
    progressBases.set(id, entry.last_opened);
    updateReplacedBar();
  }
}

async function loadLibrary() {
  await loadProgress();
  await loadClub();
  try {
    const res = await api("/api/library");
    setLibraryData(res);
    renderSections();
  } catch (e) { showLibraryError("Couldn't load library", e); }
}
let libraryFailed = false;
function showLibraryError(message, e) {
  // Books already on the screen are still more use than an empty page: keep
  // them, with the places as they now are, and say so above.
  if (allBooks.length) {
    libraryFailed = true;
    allBooks = allBooks.map((b) => ({ ...b, ...(progress.books[b.id] || {}) }));
    renderSections();
    renderSyncNotice();
    return;
  }
  els.librarySection.classList.remove("hidden");
  els.library.innerHTML = `<div class="lib-empty"><p>${escapeHtml(message)}: ${escapeHtml(e.message)}</p><button type="button" class="btn">Try again</button></div>`;
  els.library.querySelector("button").addEventListener("click", loadLibrary);
}

function setLibraryData(res) {
  if (res.test) markTestCopy();
  if (libraryFailed) { libraryFailed = false; renderSyncNotice(); }
  allBooks = (res.books || []).map((b) => ({ ...b, ...(progress.books[b.id] || {}) }));
  populateFilters();
}

// A copy for trying things out must never pass for the real library. Only ever
// switched on: an answer without the mark isn't proof of the opposite.
function markTestCopy() {
  document.body.classList.add("test-copy");
  document.title = "HonLib Test";
  document.querySelector(".brand h1").textContent = "HonLib Test";
}

function bookKind(b) { return isFinished(b) ? "complete" : isInProgress(b) ? "inprogress" : isPaused(b) ? "paused" : "library"; }
function pausedLabel(b) { return `${fmtPercent(b.percent)} · Not reading`; }

// What title and genre order by, and the shelf each book falls under. Series
// and author shelves come from browseEntries.
const ORDER_KEYS = {
  title: (b) => b.title || "",
  genre: (b) => b.genre || "",
  added: (b) => b.added_at || 0,
};
function firstLetter(s) {
  const c = (s || "").trim().charAt(0).toUpperCase();
  return /[A-Z]/.test(c) ? c : "#";
}
// Names are always shown as written. Only the order ignores a leading "The"
// (or a folder's trailing ", The"), so "The Expanse" is listed under E.
function sortName(name) {
  return (name || "").trim().replace(/^the\s+/i, "").replace(/,\s*the$/i, "");
}
function byName(a, b) {
  return sortName(a).localeCompare(sortName(b), undefined, { sensitivity: "base", numeric: true });
}
function authorsOf(b) { return b.authors?.length ? b.authors : b.author ? [b.author] : []; }
// "Pratchett, Terry" is also found by typing "Terry Pratchett".
function authorSearchText(b) {
  return authorsOf(b).map((a) => { const [last, ...first] = a.split(", "); return `${a} ${first.join(" ")} ${last}`; }).join(" ");
}
// Names already in the library, for the Author and Series suggestions when
// importing a book. Author names are supplied in HonLib's canonical
// "Last, First" display order.
function knownAuthorNames() { return browseEntries("author").map((e) => e.name); }
function knownSeriesNames() { return browseEntries("series").map((e) => e.name); }
const SECTION_KEYS = {
  title: (b) => firstLetter(b.title),
  genre: (b) => b.genre || "No genre",
};

// Home = the series or author shelves with nothing else applied; the only
// state that shows the In Progress / Journals / Complete sections.
function libIsFiltered() { return !!(libSearch.trim() || libFilter.author || libFilter.series); }
function libIsHome() {
  return ["series", "author"].includes(libView.sort) && !libIsFiltered();
}
function bookMatchesFilter(b) {
  if (libFilter.author && !authorsOf(b).some((a) => store.authorKey(a) === store.authorKey(libFilter.author))) return false;
  if (libFilter.series && store.nameKey(b.series) !== store.nameKey(libFilter.series)) return false;
  const q = libSearch.trim().toLowerCase();
  if (q && !`${b.title || ""} ${authorSearchText(b)} ${b.series || ""}`.toLowerCase().includes(q)) return false;
  return true;
}
function sortBooks(books) {
  const key = ORDER_KEYS[libView.sort] || ORDER_KEYS.title;
  const dir = libView.dir === "desc" ? -1 : 1;
  return [...books].sort((a, b) => {
    const rawA = key(a), rawB = key(b);
    if (libView.sort === "added") {
      const ka = Number(rawA) || 0, kb = Number(rawB) || 0;
      if (!ka !== !kb) return ka ? -1 : 1; // unknown dates always come last
      return (ka - kb) * dir;
    }
    const ka = String(rawA).trim(), kb = String(rawB).trim();
    if (!ka !== !kb) return ka ? -1 : 1;   // blanks always sort to the end
    return ka.localeCompare(kb, undefined, { sensitivity: "base", numeric: true }) * dir;
  });
}
// Group an already-sorted list into consecutive sections by the sort's section
// key (preserves sorted order; "#"/blank headers land naturally at the end).
function sectionize(books, sort) {
  const keyFn = SECTION_KEYS[sort] || SECTION_KEYS.title;
  const out = [];
  let cur = null;
  for (const b of books) {
    let name = keyFn(b), key = name, year = null;
    if (sort === "added") {
      const date = b.added_at ? new Date(b.added_at * 1000) : null;
      year = date ? String(date.getFullYear()) : "Date unknown";
      name = date ? date.toLocaleDateString(undefined, { month: "long" }) : "Date unknown";
      key = date ? `${year}-${date.getMonth()}` : "unknown";
    }
    if (!cur || cur.key !== key) { cur = { key, name, year, books: [] }; out.push(cur); }
    cur.books.push(b);
  }
  return out;
}

// Render a list of books into a container as either a cover grid or a table.
function fillBooks(el, books, kind) {
  el.innerHTML = "";
  if (libView.view === "table") {
    el.classList.remove("library", "group-grid");
    el.classList.add("as-table");
    el.appendChild(renderTable(books, kind));
  } else {
    el.classList.remove("as-table");
    el.classList.add("library");
    for (const b of books) el.appendChild(renderCard(b, kind || bookKind(b)));
  }
}
function renderTable(books, kind) {
  const table = document.createElement("table");
  table.className = "book-table";
  const tb = document.createElement("tbody");
  for (const b of books) tb.appendChild(renderTableRow(b, kind || bookKind(b)));
  table.appendChild(tb);
  return table;
}
function renderTableRow(b, kind) {
  const tr = document.createElement("tr");
  tr.className = "book-row";
  const cover = b.cover_url ? `<img class="row-cover" src="${b.cover_url}" alt="" loading="lazy" decoding="async">` : `<div class="row-cover row-cover-ph">${escapeHtml(initials(b.title))}</div>`;
  let status = "";
  if (kind === "inprogress") status = fmtPercent(b.percent);
  else if (kind === "paused") status = pausedLabel(b);
  else if (kind === "complete") status = "Finished";
  const added = libView.sort === "added" && b.added_at
    ? new Date(b.added_at * 1000).toLocaleDateString(undefined, { month: "long", day: "numeric" })
    : "";
  tr.innerHTML = `<td class="c-cover">${cover}</td>` +
    `<td class="c-title"><span class="row-title">${escapeHtml(b.title)}</span>${added ? `<span class="row-meta">Added ${escapeHtml(added)}</span>` : ""}${clubBookOf(b) ? '<span class="row-club-badge">Club</span>' : ""}</td>` +
    `<td class="c-author">${escapeHtml(b.author || "")}</td>` +
    `<td class="c-status"><span class="row-status">${escapeHtml(status)}</span>${bookActionsButton(b, "row-menu")}</td>`;
  tr.addEventListener("click", () => openReader(b));
  tr.querySelector("[data-book-actions]").addEventListener("click", (e) => {
    e.stopPropagation();
    openBookActions(b);
  });
  return tr;
}

// One titled section (plain h2 header + cover grid or table) appended to a
// container. Same h2 as the top-level section titles — no count, no variation.
function appendGroupBlock(container, name, books, kind, group = null) {
  const block = document.createElement("section");
  block.className = "book-group";
  // The folder this shelf stands for, so a journal that belongs to it can be
  // placed on it (journal.js).
  if (group) block.dataset.group = group;
  block.innerHTML = `<div class="lib-head"><h2>${escapeHtml(name)}</h2></div><div class="group-grid"></div>`;
  fillBooks(block.querySelector(".group-grid"), books, kind);
  container.appendChild(block);
}
function renderSections() {
  const home = libIsHome(), filtered = libIsFiltered();
  const folding = libView.shelves === "folding";
  // Results, and open shelves by title or genre, are a plain list.
  const flat = filtered || (!home && !folding);
  els.flatSection.classList.toggle("hidden", !flat);
  els.resultsHead.classList.toggle("hidden", !filtered);
  els.librarySection.classList.toggle("hidden", flat);
  els.librarySection.classList.toggle("folding", folding);
  els.inprogressSection.classList.add("hidden");
  els.finishedSection.classList.add("hidden");
  if (flat) { renderResults(); renderShelf(); return; }
  if (home) {
    const inprog = allBooks.filter(isInProgress);
    const finished = allBooks.filter(isFinished);
    els.inprogressSection.classList.toggle("hidden", !inprog.length);
    if (inprog.length) fillBooks(els.inprogress, inprog, "inprogress");
    els.finishedSection.classList.toggle("hidden", !finished.length);
    if (finished.length) fillBooks(els.finished, finished, "complete");
  }
  els.library.className = `${folding ? "" : "library"}${libView.sort === "added" ? " added-view" : ""}`.trim();
  els.library.innerHTML = allBooks.length ? "" : `<div class="shelf-books"><div class="lib-empty">No EPUBs found in the library folder.</div></div>`;
  let lastYear = null;
  for (const shelf of shelvesFor(allBooks)) {
    if (libView.sort === "added" && shelf.year !== lastYear) {
      appendYearDivider(els.library, shelf.year);
      lastYear = shelf.year;
    }
    if (folding) appendFoldingShelf(shelf, home ? "library" : null);
    else appendGroupBlock(els.library, shelf.name, shelf.books, "library", shelf.name);
  }
  renderShelf();
}
// Search and filter results never fold: they are what was asked for.
function renderResults() {
  const books = allBooks.filter(bookMatchesFilter);
  els.flatResults.className = libView.sort === "added" ? "added-view" : "";
  els.flatResults.innerHTML = "";
  if (!books.length) { els.flatResults.innerHTML = `<div class="lib-empty">${libIsFiltered() ? "No books match your search and filters." : "No EPUBs found in the library folder."}</div>`; return; }
  let lastYear = null;
  for (const shelf of shelvesFor(books)) {
    if (libView.sort === "added" && shelf.year !== lastYear) {
      appendYearDivider(els.flatResults, shelf.year);
      lastYear = shelf.year;
    }
    appendGroupBlock(els.flatResults, shelf.name, shelf.books, null, shelf.name);
  }
}
function clearSearchAndFilters() {
  clearTimeout(libSearchTimer);
  libSearch = ""; libFilter = { author: "", series: "" };
  updateLibControls(); renderSections();
}

// ---- Shelves ---------------------------------------------------------------
// The sort decides what a shelf is: a series, an author, a letter or a genre,
// never a mix. They come from the books' own details, not their folders.
const STANDALONE = "Standalone";
function seriesOrder(a, b) {
  const n = (v) => (Number.isFinite(parseFloat(v)) ? parseFloat(v) : Infinity);
  const x = n(a.series_index), y = n(b.series_index);
  return x === y ? byName(a.title, b.title) : x - y;
}
// Every series or author among these books, in order: [{ name, books }], with
// the books in reading order.
function browseEntries(type, books = allBooks) {
  const found = new Map();
  for (const b of books) {
    const names = type === "author" ? (authorsOf(b).length ? authorsOf(b) : ["Unknown Author"]) : b.series ? [b.series] : [];
    for (const name of names) {
      const key = type === "author" ? store.authorKey(name) : store.nameKey(name);
      if (!found.has(key)) found.set(key, { name, books: [], spellings: new Map() });
      const entry = found.get(key);
      entry.books.push(b);
      entry.spellings.set(name, (entry.spellings.get(name) || 0) + 1);
    }
  }
  // Files can spell one name several ways ("SMITH, ANN"): show the usual one.
  for (const e of found.values()) e.name = [...e.spellings].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const entries = [...found.values()].sort((a, b) => byName(a.name, b.name));
  for (const e of entries) {
    e.books.sort(type === "series" ? seriesOrder
      : (a, b) => (!a.series - !b.series) || byName(a.series, b.series) || seriesOrder(a, b));
  }
  return entries;
}
function shelvesFor(books) {
  if (libView.sort === "author") {
    const authors = browseEntries("author", books);
    return libView.dir === "desc" ? authors.reverse() : authors;
  }
  if (libView.sort === "series") {
    const single = books.filter((b) => !b.series).sort((a, b) => byName(a.title, b.title));
    return [...browseEntries("series", books), ...(single.length ? [{ name: STANDALONE, books: single }] : [])];
  }
  return sectionize(sortBooks(books), libView.sort);
}
// The shelves a book is on just now, so a journal can join its books (journal.js).
function shelvesOf(book) {
  if (!["series", "author"].includes(libView.sort)) return [];
  return shelvesFor(allBooks).filter((s) => s.books.some((b) => b.id === book.id)).map((s) => s.name);
}
const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 9l7 7 7-7" /></svg>';
function appendYearDivider(container, year) {
  const divider = document.createElement("div");
  divider.className = "year-divider";
  divider.textContent = year;
  container.appendChild(divider);
}
function appendFoldingShelf({ name, year, books }, kind) {
  const id = `${libView.sort}:${year || ""}:${name}`;
  const shelf = document.createElement("details");
  shelf.className = "book-group shelf";
  shelf.dataset.group = name;
  shelf.open = openShelves.has(id);
  shelf.innerHTML = `<summary class="lib-head"><h2>${escapeHtml(name)}</h2>${CHEVRON}</summary><div class="shelf-books"><div class="group-grid"></div></div>`;
  fillBooks(shelf.querySelector(".group-grid"), books, kind);
  const remember = (open) => {
    if (open === openShelves.has(id)) return;
    if (open) openShelves.add(id); else openShelves.delete(id);
    saveOpenShelves();
  };
  // Saved on the tap itself: "toggle" comes later, and a redraw or reload in
  // between would lose it. Click also covers the keyboard.
  shelf.querySelector("summary").addEventListener("click", () => {
    remember(!shelf.open);
    // Closing from a stuck title: stay at this shelf, not wherever the page
    // ends up once its books are gone.
    const above = shelf.getBoundingClientRect().top - navOffset();
    if (shelf.open && above < 0) {
      window.scrollBy(0, above);
      navLastY = window.scrollY;   // not the reader scrolling up
    }
  });
  shelf.addEventListener("toggle", markStuckShelf);
  els.library.appendChild(shelf);
}
// A shelf title gets its line only while books are scrolling under it.
function markStuckShelf() {
  const edge = navOffset();
  els.library.querySelectorAll(".shelf").forEach((shelf) => {
    const { top, bottom } = shelf.getBoundingClientRect();
    shelf.querySelector("summary").style.top = `${edge}px`;
    shelf.classList.toggle("stuck", shelf.open && top <= edge - 1 && bottom > edge);
  });
}

// ---- Top bar ---------------------------------------------------------------
// The bar waits just off screen and moves with the page: scrolling up pulls it
// into view, scrolling down pushes it back out, and it can rest part way. An
// open shelf's title sticks to its bottom edge.
const topbar = $(".topbar");
let navHeight = 0, navVisible = 0, navLastY = 0, navLastPage = 0;
function navOffset() { return Math.floor(navVisible); }
function placeNav(visible) {
  navHeight = topbar.getBoundingClientRect().height;
  // What shows anyway, near the top of the page.
  const inPlace = Math.max(0, navHeight - Math.max(0, window.scrollY));
  navVisible = Math.min(navHeight, Math.max(inPlace, visible));
  topbar.style.top = `${navVisible - navHeight}px`;
  topbar.classList.toggle("floating", navVisible > inPlace + 0.5);
  markStuckShelf();
}
// If the page itself changed (a shelf closed, a redraw), that may be what moved
// us, so the bar stays where it is.
function trackPage() {
  const page = document.documentElement.scrollHeight;
  // Within the page, so iOS bouncing off either end doesn't move the bar.
  const y = Math.max(0, Math.min(window.scrollY, page - window.innerHeight));
  const moved = page === navLastPage ? y - navLastY : 0;
  navLastPage = page;
  navLastY = y;
  return moved;
}
window.addEventListener("scroll", () => placeNav(navVisible - trackPage()), { passive: true });
// Seen as they happen, so the next scroll isn't mistaken for part of them.
if ("ResizeObserver" in window) {
  new ResizeObserver(() => { if (document.documentElement.scrollHeight !== navLastPage) trackPage(); }).observe(document.body);
}
window.addEventListener("resize", () => placeNav(navVisible >= navHeight ? Infinity : navVisible));
// Tabbing to a button in the bar shows all of it. A tap mustn't: the button
// would move out from under it.
topbar.addEventListener("focusin", (e) => {
  try { if (!e.target.matches(":focus-visible")) return; } catch { return; }
  placeNav(Infinity);
});
placeNav(0);

// Rebuild the author/series filter dropdowns from the current library, keeping
// the active selection if it still exists.
function fillSelect(sel, values, current, allLabel, labelFn) {
  if (!sel) return;
  const lbl = labelFn || ((v) => v);
  sel.innerHTML = `<option value="">${allLabel}</option>` +
    values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(lbl(v))}</option>`).join("");
  sel.value = values.includes(current) ? current : "";
}
function populateFilters() {
  const authors = browseEntries("author").map((e) => e.name);
  const series = browseEntries("series").map((e) => e.name);
  if (!authors.includes(libFilter.author)) libFilter.author = "";
  if (!series.includes(libFilter.series)) libFilter.series = "";
  fillSelect(els.filterAuthor, authors, libFilter.author, "All authors");
  fillSelect(els.filterSeries, series, libFilter.series, "All series");
}
// Reflect libView/libSearch/libFilter in the drawer controls.
function updateLibControls() {
  els.libSearch.value = libSearch;
  els.viewToggle.querySelectorAll("[data-view]").forEach((b) => b.classList.toggle("active", b.dataset.view === (libView.view === "table" ? "table" : "cover")));
  els.shelvesToggle.querySelectorAll("[data-shelves]").forEach((b) => b.classList.toggle("active", b.dataset.shelves === libView.shelves));
  els.sortToggle.querySelectorAll("[data-sort]").forEach((b) => b.classList.toggle("active", b.dataset.sort === libView.sort));
  els.sortDir.textContent = libView.sort === "added"
    ? (libView.dir === "desc" ? "Newest first" : "Oldest first")
    : (libView.dir === "desc" ? "Z → A" : "A → Z");
  // "series" groups by folder in a fixed order, so direction doesn't apply.
  els.sortDir.disabled = libView.sort === "series";
  if (els.filterAuthor) els.filterAuthor.value = libFilter.author;
  if (els.filterSeries) els.filterSeries.value = libFilter.series;
  if (els.libFont) els.libFont.value = readerSettings.font;
}
function populateFontSelect() {
  if (!els.libFont) return;
  els.libFont.innerHTML = FONTS.map((f) => `<option value="${f.id}">${escapeHtml(f.label)}</option>`).join("");
  els.libFont.value = readerSettings.font;
}
function saveOpenShelves() { try { localStorage.setItem("ebook-library.open-shelves", JSON.stringify([...openShelves])); } catch {} }
function saveLibView() { localStorage.setItem("ebook-library.libview", JSON.stringify({ view: libView.view, sort: libView.sort, dir: libView.dir, shelves: libView.shelves })); }

const MORE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>';
function bookActionsButton(book, extraClass = "") {
  return `<button type="button" class="book-menu-btn ${extraClass}" data-book-actions title="Book options" aria-label="Options for ${escapeHtml(book.title)}">${MORE_ICON}</button>`;
}
function resumeStrip(label, iso, book) {
  const date = fmtDate(iso);
  return `<div class="resume-strip"><span>${escapeHtml(label)}${date ? ` · ${escapeHtml(date)}` : ""}</span>` +
    `${bookActionsButton(book, "strip-menu")}</div>`;
}
function renderCard(b, kind) {
  const card = document.createElement("div");
  card.className = "series-card";
  const cover = b.cover_url ? `<img class="cover" src="${b.cover_url}" alt="" loading="lazy" decoding="async">` : `<div class="cover-placeholder">${escapeHtml(initials(b.title))}</div>`;
  let strip = "";
  if (kind === "inprogress") strip = resumeStrip(fmtPercent(b.percent), b.last_opened, b);
  else if (kind === "paused") strip = resumeStrip(pausedLabel(b), null, b);
  else if (kind === "complete") strip = resumeStrip("Finished", b.last_opened, b);
  card.innerHTML = `${clubBookOf(b) ? '<span class="club-badge">Club</span>' : ""}${cover}${strip}`;
  card.title = b.title;
  card.addEventListener("click", () => kind === "library" ? openBookActions(b, "unread") : openReader(b));
  card.querySelector("[data-book-actions]")?.addEventListener("click", (e) => {
    e.stopPropagation();
    openBookActions(b);
  });
  return card;
}
async function resetProgress(book) {
  if (!confirm(`Reset reading progress for "${book.title}"?`)) return false;
  try {
    await api("/api/progress/reset", { method: "POST", body: JSON.stringify({ book_id: book.id }) });
  } catch (e) { alert("Couldn't reset progress: " + e.message); return false; }
  setPending(book.id, null);
  progressBases.delete(book.id);
  await loadLibrary();
  return true;
}

async function deleteBook(book, button) {
  if (!confirm(`Permanently delete "${book.title}" from HonLib?\n\nThis removes the EPUB from library storage and can't be undone.`)) return false;
  button.disabled = true;
  try {
    let res = await api(`/api/book/${encodeURIComponent(book.id)}/delete`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    setPending(book.id, null);
    delete progress.books[book.id];
    delete progress.bookmarks[book.id];
    progressBases.delete(book.id);
    ownWrites.delete(book.id);
    // The Android shell caches GET /api/library for offline startup. Re-reading
    // it after deletion updates that cache so the removed book cannot reappear
    // from stale metadata the next time the device starts without a network.
    try { res = await api("/api/library"); } catch {}
    setLibraryData(res);
    renderSections();
    return true;
  } catch (e) {
    alert("Couldn't delete book: " + e.message);
    button.disabled = false;
    return false;
  }
}

function openModal(el, focusEl) { el.classList.remove("hidden"); if (focusEl) focusEl.focus(); }
function closeModal(el) { el.classList.add("hidden"); }

function openBookActions(book, mode = "maintenance") {
  bookActionsBook = book;
  bookActionsMode = mode;
  els.bookActionsTitle.textContent = book.title;
  els.bookActionReset.textContent = mode === "unread" ? "Read" : "Reset progress";
  // Next to "Remove from this device", "Remove" would be too easy to mistake.
  els.bookActionDelete.textContent = book.kept !== undefined ? "Delete from HonLib" : mode === "unread" ? "Remove" : "Delete book";
  els.bookActionReset.disabled = false;
  els.bookActionNotReading.classList.toggle("hidden", !isStarted(book));
  els.bookActionNotReading.textContent = isPaused(book) ? `Back to In Progress (${fmtPercent(book.percent)})` : "Not reading";
  els.bookActionNotReading.disabled = false;
  els.bookActionDelete.disabled = false;
  // Only the Android app says whether it keeps a book on the device.
  els.bookActionDevice.classList.toggle("hidden", book.kept === undefined);
  els.bookActionDevice.textContent = book.kept ? "Remove from this device" : "Keep on this device";
  els.bookActionDevice.disabled = false;
  // Only where there are others to keep it from. A private series says it all.
  els.bookActionPrivate.classList.toggle("hidden", book.private === undefined || book.private_series);
  els.bookActionPrivate.textContent = book.private ? "Show in Shared" : "Keep private";
  els.bookActionPrivate.disabled = false;
  els.bookActionPrivateSeries.classList.toggle("hidden", book.private === undefined || !book.series);
  els.bookActionPrivateSeries.textContent = book.private_series ? "Show series in Shared" : "Keep series private";
  els.bookActionPrivateSeries.disabled = false;
  renderClubPanel(book);
  renderClubAction(book);
  // Focus the title, not a button: a focused first button gets the browser's
  // focus ring and looks unlike the buttons below it.
  openModal(els.bookActionsModal, els.bookActionsTitle);
}
function closeBookActions() {
  closeModal(els.bookActionsModal);
  bookActionsBook = null;
  bookActionsMode = "maintenance";
}
els.bookActionsModal.addEventListener("click", (e) => {
  if (e.target === els.bookActionsModal || e.target.hasAttribute("data-close-book-actions")) closeBookActions();
});
els.bookActionDevice.addEventListener("click", async () => {
  const book = bookActionsBook;
  if (!book) return;
  els.bookActionDevice.disabled = true;
  try {
    const { kept } = await api(`/api/device/book/${encodeURIComponent(book.id)}`, { method: "POST", body: JSON.stringify({ keep: !book.kept }) });
    for (const b of allBooks) if (b.id === book.id) b.kept = kept;
    renderSections();
    closeBookActions();
  } catch (e) {
    alert("Couldn't change that: " + e.message);
    els.bookActionDevice.disabled = false;
  }
});
for (const [button, what, field] of [[els.bookActionPrivate, "book", "private"], [els.bookActionPrivateSeries, "series", "private_series"]]) {
  button.addEventListener("click", async () => {
    const book = bookActionsBook;
    if (!book) return;
    button.disabled = true;
    try {
      await api(`/api/book/${encodeURIComponent(book.id)}/private`, { method: "POST", body: JSON.stringify({ [what]: !book[field] }) });
      setLibraryData(await api("/api/library"));
      renderSections();
      closeBookActions();
    } catch (e) {
      alert("Couldn't change that: " + e.message);
      button.disabled = false;
    }
  });
}
els.bookActionReset.addEventListener("click", async () => {
  const book = bookActionsBook;
  if (!book) return;
  if (bookActionsMode === "unread") {
    closeBookActions();
    await openReader(book);
    return;
  }
  els.bookActionReset.disabled = true;
  const done = await resetProgress(book);
  els.bookActionReset.disabled = false;
  if (done) closeBookActions();
});
els.bookActionNotReading.addEventListener("click", async () => {
  const book = bookActionsBook;
  if (!book) return;
  els.bookActionNotReading.disabled = true;
  try {
    // A page still waiting to be sent would take the book up again.
    await flushPlaces();
    await api("/api/progress/not-reading", { method: "POST", body: JSON.stringify({ book_id: book.id, not_reading: !isPaused(book) }) });
    await loadLibrary();
    closeBookActions();
  } catch (e) {
    alert("Couldn't change that: " + e.message);
    els.bookActionNotReading.disabled = false;
  }
});
els.bookActionDelete.addEventListener("click", async () => {
  const book = bookActionsBook;
  if (!book) return;
  if (await deleteBook(book, els.bookActionDelete)) closeBookActions();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.bookActionsModal.classList.contains("hidden")) closeBookActions();
});

// ---- Book club -------------------------------------------------------------
// Club books are badged on their ordinary cards, and their book menu shows where
// each reader is. When two readers drift apart, a banner (where the update
// notice sits) nudges them back together. The server works out positions as
// chapters from the start of the series (club.py), so they compare across books.
let clubState = { enabled: false };
const CLUB_DISMISSED_KEY = "ebook-library.club-dismissed";
const CLUB_NUDGE_CHAPTERS = 2;   // how far apart before anyone is nudged

async function loadClub() {
  try { clubState = await api("/api/club"); } catch { clubState = { enabled: false }; }
  renderClubReminder();
  renderClubOffers();
}
function clubPartners() {
  return clubState.enabled ? (clubState.members || []).filter((m) => m.id !== clubState.me) : [];
}
// The club a local book belongs to, and its club id, or null.
function clubBookOf(book) {
  if (!clubState.enabled) return null;
  for (const [clubId, bookId] of Object.entries(clubState.local || {})) {
    if (bookId !== book.id) continue;
    const club = (clubState.clubs || []).find((c) => c.books.some((b) => b.club_id === clubId));
    return club ? { club, clubId } : null;
  }
  return null;
}

let clubPositions = [];
let clubPositionsRequest = null;
let clubPositionsTimer = null;
const clubReaderNames = new Intl.ListFormat("en");

function updateClubPageReaders(view) {
  const label = els.clubPageReaders;
  if (!label) return;
  const { range, section } = view?.lastLocation || {};
  const names = range ? clubPositions.filter(({ cfi }) => {
    try {
      const position = view.resolveCFI(cfi);
      if (position.index !== section?.current) return false;
      // A saved web position is a range for the partner's whole page. Its
      // start identifies their place even when their page breaks differ.
      const place = position.anchor(range.startContainer.ownerDocument);
      if (!range.isPointInRange(place.startContainer, place.startOffset)) return false;
      // Adjacent pages can share a boundary. Count it only on the page that
      // starts there; a collapsed visible range can still show an image.
      return range.collapsed || place.startContainer !== range.endContainer || place.startOffset !== range.endOffset;
    } catch {
      return false;
    }
  }).map(({ name }) => name) : [];
  const text = names.length ? `${clubReaderNames.format(names)} ${names.length === 1 ? "is" : "are"} on this page` : "";
  if (label.textContent !== text) label.textContent = text;
  label.title = text;
  label.classList.toggle("hidden", !text);
  if (!text) return;

  const doc = range.startContainer.ownerDocument;
  const frame = doc.defaultView?.frameElement;
  if (!frame || !doc.body) return;
  const frameLeft = frame.getBoundingClientRect().left;
  const viewer = els.viewer.getBoundingClientRect();
  const renderer = view.renderer;
  const pageWidth = renderer.scrollProp === "scrollLeft" && !renderer.scrolled ? renderer.size : viewer.width;
  const pageLeft = viewer.left + (viewer.width - pageWidth) / 2;
  const pageRight = pageLeft + pageWidth;
  let textLeft = pageRight;
  // The document spans the whole section. A column's midpoint distinguishes
  // visible columns from slivers of adjacent pages at the edges of the viewer.
  for (const rect of doc.body.getClientRects()) {
    const columnLeft = frameLeft + rect.left;
    const center = columnLeft + rect.width / 2;
    if (rect.width && center >= pageLeft && center < pageRight) textLeft = Math.min(textLeft, columnLeft);
  }
  label.style.paddingLeft = `${textLeft < pageRight ? Math.max(0, textLeft - viewer.left) : 0}px`;
}

function stopClubPositions() {
  clubPositionsRequest?.abort();
  clubPositionsRequest = null;
  clearTimeout(clubPositionsTimer);
  clubPositions = [];
  updateClubPageReaders(null);
}

function watchClubPositions(book, view) {
  if (!els.clubPageReaders || !(book.club_id || clubBookOf(book))) return;
  const request = new AbortController();
  clubPositionsRequest = request;
  const refresh = async () => {
    try {
      const data = await api(`/api/book/${encodeURIComponent(book.id)}/club/positions`, { signal: request.signal });
      if (request.signal.aborted) return;
      clubPositions = data.positions || [];
      updateClubPageReaders(view);
    } catch {
      // A network interruption can leave the last known positions in place.
    } finally {
      if (!request.signal.aborted) clubPositionsTimer = setTimeout(refresh, 15000);
    }
  };
  refresh();
}

function clubBookTitle(club, clubId) {
  const b = club.books.find((x) => x.club_id === clubId);
  return b ? b.title : "";
}
function chapterCount(n) { return `${n} chapter${n === 1 ? "" : "s"}`; }
// Publishers often set chapter titles in capitals ("CHAPTER ONE - RESURRECTION
// AND DEATH"). Shown as they are, they shout and wrap; title case reads better.
const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "of", "on", "or", "the", "to", "with"]);
function niceChapter(label) {
  let text = String(label || "").replace(/\s+/g, " ").trim();
  if (text && text === text.toUpperCase() && /[A-Z]/.test(text)) {
    text = text.toLowerCase().replace(/[a-z][a-z']*/g, (w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w[0].toUpperCase() + w.slice(1)));
  }
  // "Chapter One - Severian" → "Chapter One: Severian"
  return text.replace(/^((?:chapter|part|book)\s+[\w-]+)\s+[-–—:]\s+/i, "$1: ");
}
// How many chapters `member` is ahead of me (negative: behind), or null when
// either of us hasn't started.
function clubGap(club, member) {
  const mine = club.members[clubState.me]?.position;
  const theirs = club.members[member]?.position;
  if (mine == null && theirs == null) return null;
  return (theirs ?? -1) - (mine ?? -1);
}
// Where a member is, as seen from one book of the club. A partner who is ahead
// is shown by distance, never by chapter title: titles can give the plot away.
function memberPlace(club, member, clubId) {
  const m = club.members[member];
  const entry = m?.books[clubId];
  if (!entry) return { text: "Invited", percent: 0 };
  const percent = entry.percent || 0;
  const order = (id) => club.books.findIndex((b) => b.club_id === id);
  if (percent >= 0.995) return { text: "Finished", percent: 1 };
  if (m.current && order(m.current) > order(clubId)) return { text: `On to ${clubBookTitle(club, m.current)}`, percent: 1 };
  if (!percent) return { text: "Not started", percent: 0 };
  if (entry.not_reading) return { text: "Not reading now", percent };
  const gap = member === clubState.me ? 0 : clubGap(club, member);
  if (gap > 0) return { text: `${chapterCount(gap)} ahead of you`, percent };
  return { text: niceChapter(entry.chapter_label) || "Started", percent };
}

// Whether a member has put aside the book they are at.
function clubPaused(club, member) {
  const m = club.members[member];
  return !!m?.books[m.current]?.not_reading;
}

// The nudge for one club, or null when everyone is close enough together.
function clubNudge(club) {
  let worst = null;
  const reads = (member) => Object.keys(club.members[member]?.books || {}).length > 0;
  if (!reads(clubState.me)) return null; // asked, but not joined
  if (clubPaused(club, clubState.me)) return null;
  for (const p of clubPartners()) {
    if (!reads(p.id) || clubPaused(club, p.id)) continue;
    const gap = clubGap(club, p.id);
    if (gap == null || Math.abs(gap) < CLUB_NUDGE_CHAPTERS) continue;
    if (!worst || Math.abs(gap) > Math.abs(worst.gap)) worst = { partner: p, gap };
  }
  if (!worst) return null;
  const { partner, gap } = worst;
  const theyStarted = club.members[partner.id]?.position != null;
  const iStarted = club.members[clubState.me]?.position != null;
  let text;
  if (gap < 0) {
    text = theyStarted
      ? `You're ${chapterCount(-gap)} ahead of ${partner.name} in ${club.name}. Maybe read something else for a bit so ${partner.name} can catch up.`
      : `You're ${chapterCount(-gap)} into ${club.name} and ${partner.name} hasn't started yet. Maybe wait for ${partner.name} to catch up.`;
  } else {
    text = iStarted
      ? `${partner.name} is ${chapterCount(gap)} ahead of you in ${club.name}. Time to catch up!`
      : `${partner.name} is ${chapterCount(gap)} into ${club.name}. Time to start!`;
  }
  // Dismissing hides this nudge until the gap changes.
  return { text, key: `${club.key}:${partner.id}:${gap}`, size: Math.abs(gap) };
}

function renderClubPanel(book) {
  const panel = $("#book-club-panel");
  if (!panel) return;
  const found = clubBookOf(book);
  panel.classList.toggle("hidden", !found);
  if (!found) { panel.innerHTML = ""; return; }
  const { club, clubId } = found;
  const invited = club.books.find((b) => b.club_id === clubId)?.invited || [];
  const everyone = (clubState.members || []).filter((m) => club.members[m.id]?.books[clubId] || invited.includes(m.id)).sort((a, b) => (b.id === clubState.me) - (a.id === clubState.me));
  const rows = everyone.map((m) => {
    const place = memberPlace(club, m.id, clubId);
    return `<div class="club-member"><div class="club-member-line"><span class="club-who">${escapeHtml(m.id === clubState.me ? "You" : m.name)}</span>` +
      `<span class="club-where">${escapeHtml(place.text)}</span></div>` +
      `<div class="club-bar"><div style="width:${Math.round(place.percent * 100)}%"></div></div></div>`;
  }).join("");
  const nudge = clubNudge(club);
  const shared = store.clubJournalForBook({ ...book, club_id: clubId });
  panel.innerHTML = `<div class="club-head">Book club<span>${escapeHtml(club.name)}</span></div>${rows}` +
    (shared ? '<button type="button" class="btn" data-open-club-journal>Open Club Journal</button>' : "") +
    (nudge ? `<div class="club-nudge">${escapeHtml(nudge.text)}</div>` : "") +
    '<button type="button" class="btn" data-leave-club>Leave Book Club</button>';
  panel.querySelector("[data-leave-club]").addEventListener("click", (e) => leaveClub(book, club, clubId, e.currentTarget));
  panel.querySelector("[data-open-club-journal]")?.addEventListener("click", () => {
    closeBookActions();
    openJournal(shared.id);
  });
}

// A checkbox for each member who can be picked to read a book with.
function clubPickHtml(partners, picked = []) {
  return `<fieldset class="club-pick"><legend>Read with</legend>${partners.map((m) =>
    `<label class="staging-club"><input type="checkbox" data-club-pick value="${escapeHtml(m.id)}"${picked.includes(m.id) ? " checked" : ""}> ${escapeHtml(m.name)}</label>`).join("")}</fieldset>`;
}
function clubPicked(el) { return [...el.querySelectorAll("[data-club-pick]:checked")].map((box) => box.value); }

// Choosing who to read a book already on the shelf with (staging has its own
// checkboxes), and changing the invitations nobody has answered yet.
function renderClubAction(book) {
  const button = $("#book-action-club"), picker = $("#book-club-picker");
  if (!button || !picker) return;
  picker.classList.add("hidden");
  picker.innerHTML = "";
  button.setAttribute("aria-expanded", "false");
  const found = clubBookOf(book);
  const entry = found?.club.books.find((b) => b.club_id === found.clubId);
  const partners = clubPartners().filter((m) => !found?.club.members[m.id]?.books[found.clubId]);
  const show = partners.length > 0 && (!found || !!entry?.may_invite);
  button.classList.toggle("hidden", !show);
  button.disabled = false;
  if (!show) return;
  // With one other person there is nobody to choose between.
  const only = !found && partners.length === 1 ? partners[0] : null;
  button.textContent = found ? "Change who's invited" : only ? `Read with ${only.name}` : "Read with…";
  const invite = async (members, pressed) => {
    pressed.disabled = true;
    try {
      await api(`/api/book/${encodeURIComponent(book.id)}/club`, { method: "POST", body: JSON.stringify({ members }) });
      await loadClub();
      await store.sync();
      renderSections();
      if (bookActionsBook) { renderClubPanel(bookActionsBook); renderClubAction(bookActionsBook); }
    } catch (e) {
      alert("Couldn't invite: " + e.message);
      pressed.disabled = false;
    }
  };
  button.onclick = () => {
    if (only) { invite([only.id], button); return; }
    const open = picker.classList.toggle("hidden") === false;
    button.setAttribute("aria-expanded", String(open));
    if (!open) return;
    picker.innerHTML = clubPickHtml(partners, entry?.invited) + `<button type="submit" class="btn primary">${found ? "Save" : "Invite"}</button>`;
    const submit = picker.querySelector("[type=submit]");
    // A book in the club can have its last invitation taken back.
    const check = () => { submit.disabled = !found && !clubPicked(picker).length; };
    picker.onchange = check;
    check();
    picker.onsubmit = (e) => { e.preventDefault(); invite(clubPicked(picker), submit); };
  };
}

// ---- Club books we're invited to ----
// In the Club tab until joined, and in the banner until answered.
function clubOfferText(offer) {
  return `${clubReaderNames.format(offer.readers)} ${offer.readers.length === 1 ? "wants" : "want"} to read “${offer.title}” with you.`;
}
function clubJoinMeans(offer) {
  return "Everyone who joins sees each other's places and highlights in this book." +
    (offer.have ? " Your copy stays as it is, with your place. The highlights you already made in it are shown too." : "");
}
function renderClubOffers() {
  els.segClub.classList.toggle("hidden", !clubState.enabled);
  const offers = clubState.offers || [];
  els.segClub.textContent = offers.length ? `Club (${offers.length})` : "Club";
  els.clubEmpty.textContent = offers.length ? "Join to see each other's places and highlights in a book."
    : "No invitations. To invite someone, choose “Read with” in a book's options.";
  els.clubOffers.innerHTML = offers.map((o) => `
    <div class="irc-result shared-book" data-club-id="${escapeHtml(o.club_id)}">
      <div class="shared-cover">${o.has_cover ? `<img src="/api/club/${encodeURIComponent(o.club_id)}/cover" alt="" loading="lazy" decoding="async">` : ""}</div>
      <div class="irc-result-main">
        <div class="irc-title">${escapeHtml(o.title)}</div>
        <div class="irc-meta">${escapeHtml([o.author, o.series && `${o.series}${o.series_index ? ` #${o.series_index}` : ""}`].filter(Boolean).join(" · "))}</div>
        <div class="staging-note">${escapeHtml(`${clubReaderNames.format(o.readers)} ${o.readers.length === 1 ? "is" : "are"} reading this${o.have ? " · you have a copy" : ""}`)}</div>
      </div>
      <button type="button" class="btn" data-club-join aria-label="Join ${escapeHtml(o.title)}">Join</button>
    </div>`).join("");
}
async function joinClub(offer, button) {
  button.disabled = true;
  try {
    await api(`/api/club/${encodeURIComponent(offer.club_id)}/join`, { method: "POST", body: "{}" });
    await loadProgress(); // joining put it in In Progress
    await loadClub();
    // Through the usual address, so that the Android app hears of the new book.
    setLibraryData(await api("/api/library"));
    await store.sync();
    renderSections();
  } catch (e) {
    alert("Couldn't join: " + e.message);
  }
  button.disabled = false;
}
async function leaveClub(book, club, clubId, button) {
  const others = clubPartners().filter((m) => club.members[m.id]?.books[clubId]).map((m) => m.name);
  const what = others.length
    ? `The book, your place and your highlights stay. ${clubReaderNames.format(others)} will no longer see your place and highlights in it, and you won't see theirs. You can join again in the Club tab.`
    : "The book, your place and your highlights stay. Nobody has joined yet, so your invitations are taken back.";
  if (!confirm(`Leave the book club for “${book.title}”?\n\n${what}`)) return;
  button.disabled = true;
  try {
    await api(`/api/book/${encodeURIComponent(book.id)}/club/leave`, { method: "POST", body: "{}" });
    await loadClub();
    setLibraryData(await api("/api/library"));
    await store.sync();
    renderSections();
    if (bookActionsBook) { renderClubPanel(bookActionsBook); renderClubAction(bookActionsBook); }
  } catch (e) {
    alert("Couldn't leave: " + e.message);
    button.disabled = false;
  }
}
els.segClub.addEventListener("click", () => { setAddTab("club"); loadClub(); });
els.clubOffers.addEventListener("click", (e) => {
  const button = e.target.closest("[data-club-join]");
  const offer = button && clubState.offers.find((o) => o.club_id === button.closest("[data-club-id]").dataset.clubId);
  if (offer && (!offer.have || confirm(`Join with your copy of “${offer.title}”?\n\n${clubJoinMeans(offer)}`))) joinClub(offer, button);
});
// The Android app stays open for days, so a request is looked for on return.
document.addEventListener("visibilitychange", () => { if (!document.hidden && clubState.enabled && !currentBook) loadClub(); });

function clubReminder() {
  if (!clubState.enabled) return null;
  let best = null;
  for (const club of clubState.clubs || []) {
    const nudge = clubNudge(club);
    if (nudge && (!best || nudge.size > best.size)) best = nudge;
  }
  return best;
}
function renderClubReminder() {
  const banner = $("#club-reminder");
  if (!banner) return;
  const join = $("#club-reminder-join"), dismiss = $("#club-reminder-dismiss");
  const offer = (clubState.offers || []).find((o) => !o.later);
  join.classList.toggle("hidden", !offer);
  dismiss.textContent = offer ? "Not now" : "Dismiss";
  if (offer) {
    $("#club-reminder-message").textContent = clubOfferText(offer);
    banner.classList.remove("hidden");
    join.onclick = () => joinClub(offer, join);
    dismiss.onclick = async () => {
      offer.later = true;
      renderClubReminder();
      try { await api(`/api/club/${encodeURIComponent(offer.club_id)}/later`, { method: "POST", body: "{}" }); } catch {}
    };
    return;
  }
  const reminder = clubReminder();
  let dismissed = "";
  try { dismissed = localStorage.getItem(CLUB_DISMISSED_KEY) || ""; } catch {}
  if (!reminder || dismissed.split(",").includes(reminder.key)) { banner.classList.add("hidden"); return; }
  $("#club-reminder-message").textContent = reminder.text;
  banner.classList.remove("hidden");
  dismiss.onclick = () => {
    try { localStorage.setItem(CLUB_DISMISSED_KEY, [reminder.key, ...dismissed.split(",").filter(Boolean)].slice(0, 50).join(",")); } catch {}
    renderClubReminder();
  };
}

function appendLog(el, line) { el.textContent += (el.textContent ? "\n" : "") + line; el.scrollTop = el.scrollHeight; }
// ---- Searches and downloads -------------------------------------------------
// Each runs on the server and is asked after once a second. Several can run at
// once, and Stop ends all of those that write to its log.
const jobs = new Map(); // job id -> { logEl, stopEl, stopping }
function renderStop(stopEl) {
  const mine = [...jobs.values()].filter((job) => job.stopEl === stopEl);
  stopEl.classList.toggle("hidden", !mine.length);
  stopEl.disabled = mine.length > 0 && mine.every((job) => job.stopping);
}
function followJob(id, logEl, stopEl, onDone) {
  const job = { logEl, stopEl, stopping: false };
  jobs.set(id, job);
  renderStop(stopEl);
  const finish = () => { jobs.delete(id); renderStop(stopEl); };
  let next = 0, lost = false;
  const poll = async () => {
    let res;
    try {
      res = await api(`/api/jobs/${id}?since=${next}`);
    } catch (e) {
      if (e.status === 404) {
        finish();
        appendLog(logEl, "This was interrupted because HonLib restarted. Start it again.");
        return;
      }
      if (!lost) appendLog(logEl, "Lost the connection to HonLib. Still trying…");
      lost = true;
      setTimeout(poll, 1000);
      return;
    }
    if (lost) appendLog(logEl, "Connected again.");
    lost = false;
    next = res.next;
    for (const line of res.lines) appendLog(logEl, line);
    if (!res.done) { setTimeout(poll, 1000); return; }
    finish();
    if (res.error) appendLog(logEl, job.stopping ? "Stopped." : `ERROR: ${res.error}`);
    if (onDone) onDone(res);
  };
  poll();
}
async function stopJobs(stopEl) {
  const mine = [...jobs].filter(([, job]) => job.stopEl === stopEl && !job.stopping);
  await Promise.all(mine.map(async ([id, job]) => {
    job.stopping = true;
    renderStop(stopEl);
    appendLog(job.logEl, "Stopping…");
    try { await api(`/api/jobs/${id}/cancel`, { method: "POST" }); }
    catch (e) {
      // Gone already: the next time it is asked after says so.
      if (e.status === 404) return;
      job.stopping = false;
      renderStop(stopEl);
      appendLog(job.logEl, `Couldn't stop it: ${e.message}`);
    }
  }));
}

function setAddTab(tab) {
  for (const [name, button, pane] of [["add", els.segAdd, els.paneAdd], ["staging", els.segStaging, els.paneStaging], ["shared", els.segShared, els.paneShared], ["club", els.segClub, els.paneClub]]) {
    pane.classList.toggle("hidden", name !== tab);
    button.classList.toggle("active", name === tab);
    button.setAttribute("aria-selected", String(name === tab));
  }
}

// ---- Shared: every book on this server ----
let sharedBooks = [];
function renderShared(state) {
  els.sharedProblem.classList.add("hidden");
  els.sharedOff.classList.toggle("hidden", state.on);
  els.sharedList.classList.toggle("hidden", !state.on);
  sharedBooks = state.books;
  renderSharedBooks();
}
function sharedRequest(book) {
  const [first, ...others] = book.requested_by;
  const list = (names) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `Requested by ${first}` + (others.length ? ` · also added by ${list(others)}` : "");
}
function renderSharedBooks() {
  const words = els.sharedSearch.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const shown = sharedBooks.filter((b) => {
    const text = [b.title, b.author, b.series, ...b.requested_by].join(" ").toLocaleLowerCase();
    return words.every((w) => text.includes(w));
  });
  els.sharedCount.textContent = !sharedBooks.length ? "Nothing here that you don't have." : !shown.length ? "No books match." : `${shown.length} ${shown.length === 1 ? "book" : "books"}`;
  els.sharedResults.innerHTML = shown.map((b) => `
    <div class="irc-result shared-book" data-shared-id="${escapeHtml(b.id)}">
      <div class="shared-cover">${b.has_cover ? `<img src="/api/shared/${encodeURIComponent(b.id)}/cover" alt="" loading="lazy" decoding="async">` : ""}</div>
      <div class="irc-result-main">
        <div class="irc-title">${escapeHtml(b.title)}</div>
        <div class="irc-meta">${escapeHtml([b.author, b.series && `${b.series}${b.series_index ? ` #${b.series_index}` : ""}`].filter(Boolean).join(" · "))}</div>
        <div class="staging-note">${escapeHtml(sharedRequest(b))}</div>
      </div>
      ${b.added ? `<div class="shared-have">Added</div>` : `<button type="button" class="btn" data-shared-add aria-label="Add ${escapeHtml(b.title)}">Add</button>`}
    </div>`).join("");
}
async function askShared(ask) {
  try { renderShared(await ask()); }
  catch (e) {
    els.sharedOff.classList.add("hidden");
    els.sharedList.classList.add("hidden");
    els.sharedProblem.textContent = `Couldn't load the shared books: ${e.message}`;
    els.sharedProblem.classList.remove("hidden");
  }
}
async function switchShared(button, on) {
  button.disabled = true;
  await askShared(() => api("/api/shared", { method: "POST", body: JSON.stringify({ on }) }));
  button.disabled = false;
}
els.segShared.addEventListener("click", () => { setAddTab("shared"); askShared(() => api("/api/shared")); });
els.sharedOn.addEventListener("click", () => switchShared(els.sharedOn, true));
els.sharedStop.addEventListener("click", () => {
  if (confirm("Turn off Shared?\n\nOthers no longer see your books, and you no longer see theirs. Books that were already added stay.")) switchShared(els.sharedStop, false);
});
els.sharedSearch.addEventListener("input", renderSharedBooks);
els.sharedResults.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-shared-add]");
  if (!button) return;
  const book = sharedBooks.find((b) => b.id === button.closest("[data-shared-id]").dataset.sharedId);
  button.disabled = true;
  button.textContent = "Adding…";
  try {
    await api(`/api/shared/${encodeURIComponent(book.id)}/add`, { method: "POST", body: "{}" });
    book.added = true; // stays in sight until the tab is opened again
  } catch (e) {
    if (e.data?.duplicate) book.added = true;
    else alert("Couldn't add it: " + e.message);
  }
  renderSharedBooks();
  // Through the usual address, so that the Android app hears of the new book.
  try { setLibraryData(await api("/api/library")); renderSections(); } catch {}
});

function updateStagingTab(count) {
  els.segStaging.textContent = count ? `Staging (${count})` : "Staging";
}
async function loadStaging() {
  if (!els.stagingResults) return;
  try {
    const res = await api("/api/staging");
    const items = res.items || [];
    renderStaging(items);
    updateStagingTab(items.length);
    return items.length;
  } catch (e) {
    els.stagingResults.innerHTML = `<div class="lib-empty">Couldn't load staging: ${escapeHtml(e.message)}</div>`;
  }
}
let stagingOpen = null; // id of the staged book whose details are open
function stagingForm(item) {
  return `
    <div class="staging-form">
      <div class="staging-grid">
        <label>Title<input data-meta="title" type="text" value="${escapeHtml(item.title || "")}" autocomplete="off"></label>
        <label>Author<input data-meta="author" type="text" list="staging-author-options" value="${escapeHtml(item.author || "")}" autocomplete="off"></label>
        <label>Series<input data-meta="series" type="text" list="staging-series-options" value="${escapeHtml(item.series || "")}" autocomplete="off"></label>
        <label>Book #<input data-meta="series_index" type="text" inputmode="decimal" value="${escapeHtml(item.series_index || "")}" autocomplete="off"></label>
      </div>
      <div class="cover-tools">
        <button type="button" class="btn ghost" data-cover-search>Find covers</button>
        <div class="cover-candidates" data-cover-candidates></div>
      </div>
      ${clubPartners().length ? clubPickHtml(clubPartners()) : ""}
      ${HAS_SHARED ? `<label class="staging-club"><input type="checkbox" data-private> Keep private: don't show it in Shared</label>` : ""}
      <div class="row"><button type="button" class="btn primary" data-stage-import>Import</button></div>
    </div>`;
}
function renderStaging(items) {
  if (!items.length) { stagingOpen = null; els.stagingResults.innerHTML = `<div class="lib-empty">No staged books.</div>`; return; }
  // A download can finish while someone is filling in the open one: keep it as
  // it stands.
  const keptId = stagingOpen;
  const kept = keptId && els.stagingResults.querySelector(`[data-stage-id="${CSS.escape(stagingOpen)}"] .staging-form`);
  const canOpen = items.filter((item) => item.readable !== false);
  if (!canOpen.some((item) => item.id === stagingOpen)) stagingOpen = canOpen.length === 1 ? canOpen[0].id : null;
  els.stagingResults.innerHTML = items.map((item) => `
    <div class="staging-item" data-stage-id="${escapeHtml(item.id)}">
      <div class="staging-row">
        <div>
          <div class="staging-title">${escapeHtml(item.title || item.filename)}</div>
          <div class="irc-meta">${escapeHtml(item.readable === false ? item.filename : `${item.author || ""} · ${item.filename}`)}</div>
          ${item.readable === false ? `<div class="staging-note">This file isn't a readable EPUB.</div>` : ""}
          ${item.in_library ? `<div class="staging-note">Already in your library.</div>` : ""}
        </div>
        <div class="row">
          ${item.readable === false ? "" : `<button type="button" class="btn" data-stage-open aria-expanded="${item.id === stagingOpen}">Details</button>`}
          <button type="button" class="btn ghost" data-stage-discard>Discard</button>
        </div>
      </div>
      ${item.id === stagingOpen ? stagingForm(item) : ""}
    </div>`).join("") + `<datalist id="staging-author-options">${knownAuthorNames().map((name) => `<option value="${escapeHtml(name)}"></option>`).join("")}</datalist>` +
    `<datalist id="staging-series-options">${knownSeriesNames().map((name) => `<option value="${escapeHtml(name)}"></option>`).join("")}</datalist>`;
  for (const item of items) {
    const row = els.stagingResults.querySelector(`[data-stage-id="${CSS.escape(item.id)}"]`);
    row.querySelector("[data-stage-open]")?.addEventListener("click", () => {
      stagingOpen = stagingOpen === item.id ? "" : item.id;
      if (stagingOpen === "") { row.querySelector(".staging-form")?.remove(); row.querySelector("[data-stage-open]").setAttribute("aria-expanded", "false"); return; }
      renderStaging(items);
    });
    row.querySelector("[data-stage-discard]").addEventListener("click", (e) => discardStaged(item, e.currentTarget));
    if (item.id !== stagingOpen) continue;
    if (kept && keptId === item.id) row.querySelector(".staging-form").replaceWith(kept);
    else wireStagingForm(item, row);
  }
}
async function discardStaged(item, button) {
  if (!confirm(`Discard "${item.title || item.filename}"?\n\nThis permanently deletes ${item.filename} from staging.`)) return;
  button.disabled = true;
  try { await api(`/api/staging/${encodeURIComponent(item.id)}/discard`, { method: "POST", body: "{}" }); }
  catch (e) { alert("Couldn't discard it: " + e.message); }
  await loadStaging();
}
function wireStagingForm(item, row) {
  const form = row.querySelector(".staging-form");
  const details = () => {
    const payload = { filename: item.filename };
    form.querySelectorAll("[data-meta]").forEach((input) => { payload[input.dataset.meta] = input.value.trim(); });
    return payload;
  };
  form.querySelector("[data-cover-search]").addEventListener("click", async (e) => {
    const button = e.currentTarget, target = form.querySelector("[data-cover-candidates]");
    button.disabled = true;
    target.innerHTML = `<div class="lib-empty">Searching...</div>`;
    try {
      const res = await api(`/api/staging/${encodeURIComponent(item.id)}/cover-candidates`, { method: "POST", body: JSON.stringify(details()) });
      renderCoverCandidates(target, res.candidates || []);
    } catch (e) {
      target.innerHTML = `<div class="lib-empty">Couldn't find covers: ${escapeHtml(e.message)}</div>`;
    } finally {
      button.disabled = false;
    }
  });
  form.querySelector("[data-stage-import]").addEventListener("click", async (e) => {
    const button = e.currentTarget, payload = details();
    const selected = form.querySelector("[data-cover-url].selected");
    if (selected) payload.cover_url = selected.dataset.coverUrl;
    const picked = clubPicked(form);
    if (picked.length) payload.book_club = picked;
    if (form.querySelector("[data-private]")?.checked) payload.private = true;
    const send = () => api(`/api/staging/${encodeURIComponent(item.id)}/import`, { method: "POST", body: JSON.stringify(payload) });
    button.disabled = true;
    try {
      let res;
      try { res = await send(); }
      catch (e) {
        if (!e.data?.duplicate) throw e;
        if (!confirm(`${e.message}\n\nAdd another copy?`)) { button.disabled = false; return; }
        payload.allow_duplicate = true;
        res = await send();
      }
      stagingOpen = null;
      setLibraryData(res);
      if (payload.book_club) await loadClub();
      renderSections();
      await loadStaging();
    } catch (e) {
      alert("Couldn't import book: " + e.message);
      button.disabled = false;
    }
  });
}
function renderCoverCandidates(target, candidates) {
  if (!candidates.length) { target.innerHTML = `<div class="lib-empty">No cover matches found.</div>`; return; }
  target.innerHTML = candidates.map((c) => `
    <button type="button" class="cover-choice" data-cover-url="${escapeHtml(c.url)}" title="${escapeHtml(c.source)}: ${escapeHtml(c.label)}">
      <img src="/api/cover-proxy?url=${encodeURIComponent(c.url)}" alt="" loading="lazy" decoding="async">
      <span>${escapeHtml(c.source)}</span>
    </button>
  `).join("");
  target.querySelectorAll("[data-cover-url]").forEach((button) => {
    button.addEventListener("click", () => {
      target.querySelectorAll("[data-cover-url]").forEach((b) => b.classList.remove("selected"));
      button.classList.add("selected");
    });
  });
}

els.openDownload.addEventListener("click", async () => {
  setAddTab("add");
  openModal(els.downloadModal, HAS_IRC ? els.ircQuery : null);
  // Books already waiting come first.
  if (await loadStaging() && !els.paneAdd.contains(document.activeElement)) setAddTab("staging");
});
els.downloadModal.addEventListener("click", (e) => { if (e.target === els.downloadModal || e.target.hasAttribute("data-close-modal")) closeModal(els.downloadModal); });
els.segAdd.addEventListener("click", () => setAddTab("add"));
els.segStaging.addEventListener("click", () => setAddTab("staging"));

els.ircStop.addEventListener("click", () => stopJobs(els.ircStop));
els.uploadChoose.addEventListener("click", () => els.uploadFiles.click());
els.uploadFiles.addEventListener("change", async () => {
  const files = [...els.uploadFiles.files];
  els.uploadFiles.value = "";
  if (!files.length) return;
  const problems = [];
  els.uploadChoose.disabled = true;
  els.uploadStatus.classList.remove("hidden");
  for (const [i, file] of files.entries()) {
    els.uploadStatus.textContent = `Uploading ${file.name}${files.length > 1 ? ` (${i + 1} of ${files.length})` : ""}…`;
    try {
      await api(`/api/staging/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": "application/epub+zip" }, body: file });
    } catch (e) { problems.push(`${file.name}: ${e.message}`); }
  }
  els.uploadChoose.disabled = false;
  els.uploadStatus.textContent = problems.length ? `Not added: ${problems.join("; ")}` : "";
  els.uploadStatus.classList.toggle("hidden", !problems.length);
  await loadStaging();
  if (!problems.length) setAddTab("staging");
});

els.ircSearch.addEventListener("click", async () => {
  const query = els.ircQuery.value.trim();
  if (!query) return alert("Enter a search query.");
  els.ircLog.textContent = ""; els.ircLog.classList.remove("hidden"); els.ircResults.innerHTML = "";
  try { const res = await api("/api/irc/search", { method: "POST", body: JSON.stringify({ query }) }); followJob(res.job_id, els.ircLog, els.ircStop, renderIrcResults); }
  catch (e) { appendLog(els.ircLog, `ERROR: ${e.message}`); }
});
function renderIrcResults(res) {
  const results = res.result || [];
  els.ircResults.innerHTML = results.length ? results.map((r, i) => `
    <div class="irc-result">
      <div class="irc-result-main">
        <div class="irc-title">${escapeHtml(r.filename)}</div>
        <div class="irc-meta">${escapeHtml(r.size || "size unknown")} · ${escapeHtml(r.bot)}</div>
      </div>
      <button class="btn ghost" data-irc-index="${i}">Download</button>
    </div>
  `).join("") : "<div class='lib-empty'>No EPUB results found.</div>";
  els.ircResults.querySelectorAll("[data-irc-index]").forEach((button) => {
    button.addEventListener("click", async () => {
      const result = results[Number(button.dataset.ircIndex)];
      els.ircLog.classList.remove("hidden");
      appendLog(els.ircLog, `Requesting ${result.filename}`);
      try {
        const started = await api("/api/irc/download", { method: "POST", body: JSON.stringify({ result }) });
        followJob(started.job_id, els.ircLog, els.ircStop, loadStaging);
      } catch (e) {
        appendLog(els.ircLog, `ERROR: ${e.message}`);
      }
    });
  });
}

// Resolve once the viewer has a real (non-zero) width, so foliate measures and
// navigates against a laid-out container instead of a 0px one. Falls back after
// a timeout so a stuck layout never hangs the open.
function awaitViewerSize(timeout = 2000) {
  return new Promise((resolve) => {
    const start = performance.now();
    const check = () => {
      if ((els.viewer.clientWidth || 0) > 0 || performance.now() - start > timeout) resolve();
      else requestAnimationFrame(check);
    };
    check();
  });
}
async function openReader(book, nextVisit = null) {
  readerReady = false;
  catchingUp = null;
  stopClubPositions();
  visit = nextVisit;
  lastRelocateMarker = null;
  pageTurnsSinceRefresh = 0;
  // A visit made from inside the reader replaces the book that is open.
  if (readerView) { try { readerView.close(); } catch {} readerView.remove(); readerView = null; }
  closeReaderSheets();
  pendingSelection = null; heldTint = null; settledStart = null; carrying = false; pressed = null; sheetSpan = null; markRects.clear(); tints.clear(); drawnMarks.clear();
  els.reader.classList.remove("hidden"); document.body.classList.add("reader-open");
  // Re-pull progress from the server before restoring position. The in-memory
  // `progress` map can be stale if this tab has been open while another device
  // advanced; restoring (and then re-saving) that stale spot is what clobbers
  // newer cross-device progress.
  // When they can't be loaded, the last known token goes with the next save, so
  // that a newer place on the server is still protected.
  await loadProgress();
  const fresh = progress.books[book.id], waiting = pendingPlaces[book.id];
  if (fresh) book = { ...book, ...fresh };
  progressBases.set(book.id, waiting ? waiting.base || (waiting.first ? null : undefined) : fresh?.last_opened || null);
  // Last session's writes are someone else's history now: if another device has
  // since moved to a position this one once wrote, that is a real catch-up.
  ownWrites.delete(book.id);
  currentBook = book;
  updateUnsaved();
  updateClubReaderPolling();
  store.sync();
  updateVisitBar();
  els.reader.classList.remove("chrome-hidden");
  // Opening + parsing a book can take a few seconds; show a loading overlay so
  // the reader isn't just a blank screen until the first page renders.
  els.readerLoading.textContent = "Loading…"; els.readerLoading.classList.remove("hidden");
  els.tocList.innerHTML = ""; els.bookmarksList.innerHTML = ""; closeTocView();
  currentLocation = { fraction: 0, tocHref: null, cfi: null, label: "Bookmark", sectionIndex: 0, timeSection: null, timeTotal: null };
  sectionFractions = []; chapters = []; bookMinutes = 0; progressSegments = [];
  if (els.readerProgressSegments) els.readerProgressSegments.innerHTML = "";
  updateBookmarkButton();
  readerView = document.createElement("foliate-view");
  readerView.className = "foliate-reader";
  els.viewer.appendChild(readerView);
  readerView.addEventListener("relocate", async (e) => {
    // First real position means the page has rendered — drop the loading overlay.
    els.readerLoading.classList.add("hidden");
    const loc = e.detail || {};
    const turned = !!lastRelocateMarker && readerRelocateMarker(loc) !== lastRelocateMarker;
    const selected = pendingSelection && sectionIndexOf(pendingSelection.doc) != null ? pendingSelection : null;
    sheetSpan = null;
    // A passage carried over the turn asks for its end on the new page.
    if (selected && turned && carrying) openCarryBar();
    // The same page, laid out again: what is selected is still here, moved.
    else if (selected && !turned) {
      sheetSpan = spanInReader(selected.doc, selected.range.getClientRects());
      placeReaderSheets();
    } else {
      // The page has changed, and what was selected has gone with it. Left
      // behind, it would go on taking taps from somewhere it can't be seen.
      closeDictPopover();
      closeSelectionBar();
      if (pendingSelection) dropSelection();
    }
    noteReaderRelocate(loc);
    try { settledStart = readerView.renderer.start; } catch { settledStart = null; }
    currentLocation = {
      fraction: loc.fraction || 0,
      tocHref: loc.tocItem?.href || null,
      cfi: loc.cfi || null,
      label: tocItemLabel(loc.tocItem),
      // foliate derives these from the spine section sizes: which section we're
      // in, and the minutes left in it and in the whole book.
      sectionIndex: loc.section?.current ?? 0,
      timeSection: Number.isFinite(loc.time?.section) ? loc.time.section : null,
      timeTotal: Number.isFinite(loc.time?.total) ? loc.time.total : null,
    };
    updateProgressUI();
    updateClubPageReaders(e.currentTarget);
    updateBookmarkButton();
    if (!els.tocView.classList.contains("hidden")) updateTocView();
    if (readerReady && !visit && !catchingUp) await saveBookProgress(book, loc.cfi || null, loc.fraction || 0);
  });
  // foliate asks how to draw each annotation it is given, and gives every
  // section an empty overlay when it loads.
  readerView.addEventListener("draw-annotation", (e) => {
    const { draw, annotation, doc, range } = e.detail;
    draw(passageMark, { id: annotation.id, doc, range });
  });
  readerView.addEventListener("create-overlay", (e) => drawSectionMarks(e.detail.index));
  // The book renders in a sandboxed iframe that captures keyboard focus, so
  // forward key events from each loaded chapter document to our handler too.
  readerView.addEventListener("load", (e) => {
    const doc = e.detail?.doc;
    if (!doc) return;
    // Listen on both the document and its window, in capture phase, so a
    // forwarded hardware/volume key is caught no matter how it's dispatched.
    doc.addEventListener("keydown", handleReaderKey, true);
    doc.defaultView?.addEventListener("keydown", handleReaderKey, true);
    wireReaderInput(doc);
    // Each page turn into a new section spawns a fresh iframe; foliate only
    // refocuses it when the old view already had focus, so after using the
    // toolbar the new section can end up with no focused, wired frame — and
    // hardware page-turn keys go nowhere. Force focus onto this loaded section.
    try { readerView.renderer?.focusView?.(); } catch {}
  });
  await ensureFontAdvance(currentReaderFont());
  try {
    await readerView.open(`/api/book/${book.id}/file`);
  } catch {
    if (visit) showVisitUnavailable();
    else await showOpenProblem(book);
    return;
  }
  watchClubPositions(book, readerView);
  ownPageTurns(readerView.renderer);
  readerView.renderer.addEventListener("scroll", keepThePage);
  // An older shell can serve a library listing that predates book keys. The
  // book itself says what its key is: the server derives it from the same
  // identifier.
  if (!book.key) {
    const identifier = String(readerView.book?.metadata?.identifier || "").trim().replace(/\s+/g, " ");
    if (identifier) currentBook = book = { ...book, key: `id:${identifier}` };
  }
  // The TOC is available as soon as the book is parsed; render it now so it
  // never depends on layout/render timing (which is flaky on slow devices).
  els.tocList.innerHTML = renderToc(readerView.book?.toc || []);
  // Section sizes and the TOC are known once the book is parsed; group the spine
  // into chapters and build the book bar's segments now so the first relocate
  // can paint them.
  try { sectionFractions = readerView.getSectionFractions?.() || []; } catch { sectionFractions = []; }
  buildChapterModel();
  buildProgressSegments();
  readerView.renderer.setAttribute("flow", "paginated");
  readerView.renderer.setAttribute("max-column-count", "1");
  // Wait for the viewer to have a real size before measuring/navigating — on
  // device it is still 0px right after un-hiding, which made the restore to the
  // saved position miss (leaving the book at the start) until a manual goTo.
  await awaitViewerSize();
  applyReaderTheme();
  // A visit opens at its passage; reading opens at the saved place.
  const start = visit ? (visit.passage.source?.cfi || null)
    : (book.cfi || (Number.isFinite(book.percent) && book.percent > 0 ? { fraction: book.percent } : null));
  try {
    await readerView.init({ lastLocation: start, showTextStart: true });
  } catch {
    // A stale/unresolvable CFI shouldn't blank the reader — open at the start.
    try { await readerView.init({ lastLocation: null, showTextStart: true }); } catch {}
  }
  applyReaderTheme();
  els.readerLoading.classList.add("hidden");
  els.tocList.innerHTML = renderToc(readerView.book.toc || []);
  // Re-assert the saved position once layout has settled; the first goTo during
  // init can land short if the view was still sizing (this is the same path that
  // "picking a chapter" exercises). Only then do we allow progress to save.
  requestAnimationFrame(() => requestAnimationFrame(async () => {
    if (start) { try { await readerView.goTo(start); } catch {} }
    applyReaderTheme();
    readerReady = true;
  }));
}
function renderToc(items, depth = 0) {
  return items.map((i) => {
    const label = typeof i.label === "string" ? i.label : Object.values(i.label || {})[0] || "Chapter";
    const children = i.subitems || i.children || [];
    return `<button class="toc-item" data-href="${escapeHtml(i.href)}" style="padding-left:${16 + depth * 18}px">${escapeHtml(label)}</button>${children.length ? renderToc(children, depth + 1) : ""}`;
  }).join("");
}
function tocItemLabel(item) {
  if (!item) return "Bookmark";
  if (typeof item.label === "string") return item.label || "Bookmark";
  return Object.values(item.label || {})[0] || "Bookmark";
}
function currentBookmarks() {
  return currentBook ? (progress.bookmarks?.[currentBook.id] || []) : [];
}
function currentBookmark() {
  return currentLocation.cfi ? currentBookmarks().find((item) => item.cfi === currentLocation.cfi) : null;
}
function updateBookmarkButton() {
  const marked = !!currentBookmark();
  const available = !!currentBook && !!currentLocation.cfi;
  els.bookmarkToggle.classList.toggle("active", marked);
  els.bookmarkToggle.classList.toggle("unavailable", !available);
}
function renderBookmarks() {
  const items = currentBookmarks().slice().sort((a, b) => (a.percent || 0) - (b.percent || 0));
  els.bookmarksList.innerHTML = items.length ? items.map((item) => {
    const pct = Math.round((Number(item.percent) || 0) * 100);
    const date = fmtDate(item.created_at);
    return `<button class="toc-item bookmark-item" data-cfi="${escapeHtml(item.cfi)}"><span class="bookmark-item-label">${escapeHtml(item.label || "Bookmark")}</span><span class="bookmark-item-meta">${pct}% through${date ? ` · ${escapeHtml(date)}` : ""}</span></button>`;
  }).join("") : '<div class="bookmarks-empty">No bookmarks yet. Tap the upper-right corner of a page to add one.</div>';
}
function setTocTab(tab) {
  tocTab = tab === "bookmarks" || tab === "passages" ? tab : "contents";
  const tabs = { contents: [els.tocContentsTab, els.tocList], bookmarks: [els.tocBookmarksTab, els.bookmarksList], passages: [els.tocPassagesTab, els.passagesPanel] };
  for (const [name, [button, panel]] of Object.entries(tabs)) {
    button.classList.toggle("active", name === tocTab);
    button.setAttribute("aria-selected", String(name === tocTab));
    panel.classList.toggle("hidden", name !== tocTab);
  }
  els.tocLocation.classList.toggle("hidden", tocTab !== "contents");
  if (tocTab === "bookmarks") { renderBookmarks(); els.bookmarksList.scrollTop = 0; }
  if (tocTab === "passages") { renderPassagesPanel(); els.passagesList.scrollTop = 0; }
  setPassagesPolling(tocTab === "passages");
}
async function toggleBookmark() {
  if (bookmarkSaving || !currentBook || !currentLocation.cfi) return;
  bookmarkSaving = true;
  const bookId = currentBook.id;
  const cfi = currentLocation.cfi;
  const bookmarked = !currentBookmark();
  try {
    const data = await api("/api/bookmarks", {
      method: "POST",
      body: JSON.stringify({
        book_id: bookId,
        cfi,
        bookmarked,
        percent: currentLocation.fraction || 0,
        label: currentLocation.label || "Bookmark",
      }),
    });
    progress.bookmarks ||= {};
    progress.bookmarks[bookId] = data.bookmarks || [];
    if (!progress.bookmarks[bookId].length) delete progress.bookmarks[bookId];
    updateBookmarkButton();
    if (tocTab === "bookmarks") renderBookmarks();
  } catch (e) {
    alert(`Couldn't ${bookmarked ? "add" : "remove"} bookmark: ${e.message}`);
  } finally {
    bookmarkSaving = false;
  }
}
// Highlight the chapter the reader is currently in, and return its button.
function markCurrentTocItem() {
  let current = null;
  els.tocList.querySelectorAll(".toc-item").forEach((b) => {
    const on = !!currentLocation.tocHref && b.dataset.href === currentLocation.tocHref;
    b.classList.toggle("current", on);
    if (on) current = b;
  });
  return current;
}
function updateTocView() {
  const pct = Math.round((currentLocation.fraction || 0) * 100);
  els.tocLocation.innerHTML = `You're about <span class="pct">${pct}%</span> through.`;
  return markCurrentTocItem();
}
function openTocView(tab = "contents") {
  closeReaderPopups();
  closeReaderSheets();
  const current = updateTocView();
  setTocTab(tab);
  els.tocView.classList.remove("hidden");
  if (current) current.scrollIntoView({ block: "center" });
  else els.tocList.scrollTop = 0;
}
function closeTocView() { els.tocView.classList.add("hidden"); setPassagesPolling(false); }
function closeReader() { stopClubPositions(); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); if (readerView) { readerView.close(); readerView.remove(); } readerView = null; currentBook = null; updateClubReaderPolling(); visit = null; lastRelocateMarker = null; pageTurnsSinceRefresh = 0; clearTimeout(refreshFlashTimer); els.reader.classList.remove("refresh-inverted"); closeTocView(); closeReaderPopups(); closeReaderSheets(); pendingSelection = null; heldTint = null; settledStart = null; carrying = false; pressed = null; sheetSpan = null; markRects.clear(); tints.clear(); drawnMarks.clear(); updateVisitBar(); els.reader.classList.add("hidden"); document.body.classList.remove("reader-open"); loadLibrary(); }
function saveReaderSettings() { localStorage.setItem("ebook-library.reader", JSON.stringify(readerSettings)); }
// Measure a font's average glyph advance once (it never changes for a face), so
// we can solve for the font size that yields a given characters-per-line measure.
async function ensureFontAdvance(font) {
  if (fontAdvanceCache[font.id]) return fontAdvanceCache[font.id];
  const primary = font.stack.split(",")[0];
  try { await document.fonts.load(`100px ${primary}`); await document.fonts.ready; } catch {}
  const ctx = document.createElement("canvas").getContext("2d");
  ctx.font = `100px ${font.stack}`;
  const width = ctx.measureText(MEASURE_SAMPLE).width;
  fontAdvanceCache[font.id] = (width / MEASURE_SAMPLE.length) / 100;
  return fontAdvanceCache[font.id];
}
// The width of a single text column, as foliate has actually laid it out.
function readerColumnWidth() {
  try {
    const doc = readerView?.renderer?.getContents?.()[0]?.doc;
    if (doc) {
      const cw = parseFloat(getComputedStyle(doc.documentElement).columnWidth);
      if (cw > 0) return cw;
    }
  } catch {}
  // Fallback before the document has rendered: approximate from the view width.
  const w = els.viewer.clientWidth || window.innerWidth;
  return w * (1 - READER_GAP_PCT / 100);
}
// How much to ease the cpl target for a given column width (1 = no easing on
// large screens, down to READER_SCALE_MIN on small ones).
function progressiveCplFactor(colWidth) {
  if (colWidth >= READER_WIDTH_FULL) return 1;
  if (colWidth <= READER_WIDTH_MIN) return READER_SCALE_MIN;
  const t = (colWidth - READER_WIDTH_MIN) / (READER_WIDTH_FULL - READER_WIDTH_MIN);
  return READER_SCALE_MIN + (1 - READER_SCALE_MIN) * t;
}
// font_size = column_width / (eased_target_cpl * advance) * user fontScale
function computeReaderFontSize() {
  const advance = fontAdvanceCache[currentReaderFont().id] || 0.5;
  const w = readerColumnWidth();
  const cpl = READER_BASE_CPL * progressiveCplFactor(w);
  return (w / (cpl * advance)) * (readerSettings.fontScale || 1);
}
function updateSizeButtons() {
  if (!els.sizeToggle) return;
  const s = readerSettings.fontScale || 1;
  els.sizeToggle.querySelectorAll("button[data-step]").forEach((b) => {
    const up = Number(b.dataset.step) > 0;
    b.disabled = up ? s >= FONT_SCALE_MAX - 1e-6 : s <= FONT_SCALE_MIN + 1e-6;
  });
}
function columnsConstrained() { return readerSettings.columns !== false; }
function spreadEnabled() { return readerSettings.spread === true; }
// Spread is a layout response, not a request to rotate the device. This avoids
// the orientation feedback loop caused by locking the screen from JavaScript:
// the user's physical rotation makes the viewport wide, and that alone opens
// the second page. Upright and small screens always remain single-page.
function spreadActive() {
  const width = els.viewer.clientWidth || window.innerWidth;
  const height = els.viewer.clientHeight || window.innerHeight;
  return spreadEnabled() && width >= SPREAD_MIN_WIDTH && width > height;
}
function rootFontPx() { return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16; }
function updateSpreadButton() {
  if (!els.readerSpread) return;
  const enabled = spreadEnabled();
  const active = spreadActive();
  els.readerSpread.innerHTML = enabled ? SPREAD_ON_SVG : SPREAD_OFF_SVG;
  els.readerSpread.setAttribute("aria-pressed", String(enabled));
  els.readerSpread.title = !enabled ? "Two-page spread in landscape: off"
    : active ? "Two-page spread in landscape: on"
      : "Two-page spread: rotate to landscape";
  els.reader.dataset.spread = active ? "active" : enabled ? "waiting" : "off";
}
function updateColumnsButton() {
  if (!els.readerColumns) return;
  const constrained = columnsConstrained();
  els.readerColumns.innerHTML = constrained ? COLUMNS_ON_SVG : COLUMNS_OFF_SVG;
  els.readerColumns.title = constrained ? "Column width: constrained" : "Column width: fill screen";
}
function progressEnabled() { return readerSettings.progress !== false; }
// The chapter containing the current position, or null before the first
// relocate. Keyed off the spine index rather than the book fraction: on the last
// page of a section foliate's fraction includes a one-page lookahead that can
// tip just past the chapter boundary, which would flip the bar a page early.
function currentChapter() {
  const index = currentLocation.sectionIndex ?? 0;
  return chapters.find((c) => index >= c.firstSection && index <= c.lastSection) || null;
}
// How far through the current chapter we are, 0-1. foliate's fraction is
// page-granular ((page - 1) / (pages - 2) within a section, plus one page of
// lookahead) so this reaches a true 100% on the chapter's last page.
function chapterFraction() {
  const chapter = currentChapter();
  if (!chapter) return sectionFraction();
  const span = chapter.end - chapter.start;
  if (!(span > 0)) return sectionFraction();
  return Math.min(1, Math.max(0, ((currentLocation.fraction || 0) - chapter.start) / span));
}
// Fallback for books we can't group into chapters (a format foliate gives no
// section sizes for, so buildChapterModel has nothing to work from): how far
// through the current spine section we are. foliate's paginator counts pages per
// section with 2 blank padding pages, so the position is (page - 1) / (pages - 2).
function sectionFraction() {
  const r = readerView?.renderer;
  if (!r) return 0;
  // r.pages/r.page read the paginator's internal view, which is briefly
  // undefined before the first section renders — reading it then throws.
  // Unguarded, that throw propagates up through updateProgressUI and aborts
  // applyReaderTheme before it sets the theme icon, applies the content styles
  // (leaving dark text on a dark background), and sets readerReady (so progress
  // never saves). Treat a not-yet-rendered view as 0.
  try {
    const pages = r.pages || 0, page = r.page || 0;
    if (pages > 2) return Math.min(1, Math.max(0, (page - 1) / (pages - 2)));
    return r.atEnd ? 1 : 0;
  } catch { return 0; }
}
// Minutes left in the current chapter. foliate only reports this per spine
// section, which is wrong for a chapter split across several — derive it from
// the chapter's remaining share of the book instead.
function chapterTimeLeft() {
  const chapter = currentChapter();
  if (!chapter || !bookMinutes) return currentLocation.timeSection;
  return Math.max(0, chapter.end - (currentLocation.fraction || 0)) * bookMinutes;
}
function progressModeIndex() {
  const raw = Math.round(Number(readerSettings.progressMode) || 0);
  return raw >= 0 && raw < PROGRESS_MODES.length ? raw : 0;
}
function progressMode() { return PROGRESS_MODES[progressModeIndex()]; }
function cycleProgressMode() {
  readerSettings.progressMode = (progressModeIndex() + 1) % PROGRESS_MODES.length;
  saveReaderSettings();
  updateProgressUI();
}
// Minutes remaining -> "h:mm". foliate estimates from section byte sizes at a
// fixed 1600 chars/minute, so this is a steady book-wide estimate rather than a
// measure of how fast this reader actually reads.
function formatTimeLeft(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return "";
  const total = Math.round(minutes);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
// Both readouts follow the bar they sit above: the chapter modes describe the
// current chapter, the book modes the whole book.
function progressLabelText(mode) {
  const chapter = mode.scope === "chapter";
  if (mode.label === "percent") {
    const fraction = chapter ? chapterFraction() : currentLocation.fraction || 0;
    return `${Math.round(fraction * 100)}%`;
  }
  if (mode.label !== "time") return "";
  const time = formatTimeLeft(chapter ? chapterTimeLeft() : currentLocation.timeTotal);
  return time ? `${time} left in ${chapter ? "chapter" : "book"}` : "";
}
// foliate's `sizePerTimeUnit` — the chars/minute it assumes when estimating how
// long a section takes to read (view.js passes 1600 when it builds
// SectionProgress). Mirrored here so per-chapter estimates match per-book ones.
const FOLIATE_CHARS_PER_MINUTE = 1600;
// Group the spine into chapters. A chapter is a run of consecutive spine
// sections that the TOC assigns to the same entry: publishers routinely split
// one long chapter across several spine files and give only the first a TOC
// entry (Seveneves' "Ymir" is Chapter_10.xhtml + Chapter_10a.xhtml). Treating
// each spine section as its own chapter made the chapter bar restart at 0%
// partway through such a chapter, and painted a book-bar segment that the
// contents view had no entry for and so could never navigate back to.
//
// foliate already resolves the owning TOC entry per section — including filling
// the gap for a continuation file — so ask it rather than re-deriving hrefs.
function buildChapterModel() {
  chapters = [];
  bookMinutes = 0;
  const sections = readerView?.book?.sections || [];
  if (!sections.length || sectionFractions.length !== sections.length + 1) return;
  // Non-linear sections (cover, nav) are sized 0 by foliate and so contribute
  // no reading time; mirror that here rather than counting them.
  const sizes = sections.map((s) => (s.linear !== "no" && s.size > 0 ? s.size : 0));
  bookMinutes = sizes.reduce((a, b) => a + b, 0) / FOLIATE_CHARS_PER_MINUTE;
  const owners = sections.map((_, i) => {
    // No range argument: this asks which TOC entry owns the *start* of the
    // section, which is what defines a chapter boundary.
    try { return readerView.getProgressOf(i)?.tocItem || null; } catch { return null; }
  });
  // Formats with no TOC (or none foliate can map to the spine) give every
  // section a null owner, which would collapse the whole book into one chapter.
  // Fall back to one chapter per spine section — the previous behaviour.
  const grouped = owners.some(Boolean);
  for (let i = 0; i < sections.length; i++) {
    const last = chapters[chapters.length - 1];
    // Sections with no owner at all only occur ahead of the first TOC entry
    // (foliate's gap-filling covers everything after it), so merging them keeps
    // unnavigable front matter as one block instead of several stray segments.
    if (grouped && last && last.tocItem === owners[i]) {
      last.lastSection = i;
      last.end = sectionFractions[i + 1];
      continue;
    }
    chapters.push({
      tocItem: owners[i],
      firstSection: i,
      lastSection: i,
      start: sectionFractions[i],
      end: sectionFractions[i + 1],
    });
  }
}
// The book bar is one segment per chapter, sized by that chapter's share of the
// book — so a chapter twice as long as its neighbours is twice as wide.
// Chapters foliate gives no size (non-linear front/back matter) are skipped.
function buildProgressSegments() {
  progressSegments = [];
  if (!els.readerProgressSegments) return;
  els.readerProgressSegments.innerHTML = "";
  const frag = document.createDocumentFragment();
  for (const [index, chapter] of chapters.entries()) {
    const share = chapter.end - chapter.start;
    if (!(share > 0)) continue;
    const seg = document.createElement("div");
    seg.className = "reader-progress-seg";
    seg.style.flexGrow = String(share);
    const fill = document.createElement("div");
    fill.className = "reader-progress-fill";
    seg.appendChild(fill);
    frag.appendChild(seg);
    progressSegments.push({ index, fill });
  }
  els.readerProgressSegments.appendChild(frag);
}
function paintProgressSegments() {
  const current = chapters.indexOf(currentChapter());
  const within = chapterFraction() * 100;
  for (const { index, fill } of progressSegments) {
    const pct = index < current ? 100 : index > current ? 0 : within;
    fill.style.width = `${pct.toFixed(1)}%`;
  }
}
function updateProgressUI() {
  if (!els.readerProgress) return;
  const on = progressEnabled();
  els.readerProgress.classList.toggle("hidden", !on);
  els.readerProgressCycle?.classList.toggle("hidden", !on);
  if (!on) return;
  const mode = progressMode();
  // A book with no usable section sizes can't be segmented; fall back to a
  // single bar showing the overall fraction rather than an empty strip.
  const segmented = mode.scope === "book" && progressSegments.length > 1;
  els.readerProgressTrack?.classList.toggle("hidden", segmented);
  els.readerProgressSegments?.classList.toggle("hidden", !segmented);
  if (segmented) paintProgressSegments();
  else if (els.readerProgressFill) {
    const fraction = mode.scope === "book" ? currentLocation.fraction || 0 : chapterFraction();
    els.readerProgressFill.style.width = `${(fraction * 100).toFixed(1)}%`;
  }
  if (els.readerProgressLabel) {
    const text = progressLabelText(mode);
    els.readerProgressLabel.textContent = text;
    els.readerProgressLabel.classList.toggle("hidden", !text);
  }
  if (els.readerProgressCycle) els.readerProgressCycle.title = `Reading progress: ${mode.name}`;
}
function updateProgressButton() {
  if (!els.readerProgressToggle) return;
  els.readerProgressToggle.innerHTML = progressEnabled() ? PROGRESS_ON_SVG : PROGRESS_OFF_SVG;
  els.readerProgressToggle.title = progressEnabled() ? `Reading progress: ${progressMode().name}` : "Reading progress: off";
}
function refreshEveryPages() { return Math.max(0, Math.min(25, Math.round(Number(readerSettings.refreshEvery) || 0))); }
function formatRefreshEvery(value) { return value > 0 ? `After ${value} ${value === 1 ? "Page" : "Pages"}` : "Off"; }
function updateRefreshPanelUI() {
  const value = refreshEveryPages();
  if (els.readerRefreshSlider) els.readerRefreshSlider.value = String(value);
  if (els.readerRefreshValue) els.readerRefreshValue.textContent = formatRefreshEvery(value);
}
function updateRefreshButton() {
  if (!els.readerRefresh) return;
  const value = refreshEveryPages();
  els.readerRefresh.title = value > 0 ? `Page refresh: after ${value} ${value === 1 ? "page" : "pages"}` : "Page refresh: off";
}
function closeReaderRefreshMenu() { els.readerRefreshPanel.classList.add("hidden"); }
function toggleReaderRefreshMenu() {
  if (els.readerRefreshPanel.classList.contains("hidden")) {
    closeReaderFontMenu();
    updateRefreshPanelUI();
    els.readerRefreshPanel.classList.remove("hidden");
  } else closeReaderRefreshMenu();
}
function closeReaderPopups() {
  closeReaderFontMenu();
  closeReaderRefreshMenu();
}
function triggerReaderRefreshFlash() {
  clearTimeout(refreshFlashTimer);
  // Invert the fully rendered reader long enough to trigger an e-ink waveform
  // refresh without covering the page or interrupting reading.
  els.reader.classList.add("refresh-inverted");
  refreshFlashTimer = setTimeout(() => {
    els.reader.classList.remove("refresh-inverted");
  }, 400);
}
function readerRelocateMarker(loc) {
  const page = readerView?.renderer?.page || 0;
  const section = loc.section?.current ?? loc.section?.index ?? loc.tocItem?.href ?? "";
  return `${section}|${page}|${loc.cfi || ""}`;
}
function noteReaderRelocate(loc) {
  const marker = readerRelocateMarker(loc);
  const prevFraction = currentLocation.fraction || 0;
  const nextFraction = Number(loc.fraction) || 0;
  const movedForward = nextFraction > prevFraction + 1e-6;
  if (!lastRelocateMarker) {
    lastRelocateMarker = marker;
    return;
  }
  if (marker === lastRelocateMarker) return;
  lastRelocateMarker = marker;
  if (!readerReady || !movedForward) return;
  const every = refreshEveryPages();
  if (!every) return;
  pageTurnsSinceRefresh += 1;
  if (pageTurnsSinceRefresh >= every) {
    pageTurnsSinceRefresh = 0;
    triggerReaderRefreshFlash();
  }
}
// Size the column. Constrained: cap it at a max width. Unconstrained: let it
// fill the view with 2rem of device padding on each side. `gap` is a % of the
// view, so derive the % that yields ~2rem; `max-inline-size` is set last as it
// forces foliate to re-lay-out, refreshing the column width we then measure.
function applyReaderLayout() {
  if (!readerView) return;
  const spread = spreadActive();
  readerView.renderer.setAttribute("max-column-count", spread ? "2" : "1");
  if (columnsConstrained()) {
    // A spread already has a strong visual break at its centre fold and is
    // intended to make fuller use of a wide screen. Keep breathing room, but
    // use half the single-page gutters and top/bottom margin.
    readerView.renderer.setAttribute("gap", `${spread ? READER_GAP_PCT / 2 : READER_GAP_PCT}%`);
    readerView.renderer.setAttribute("margin", `${spread ? READER_MARGIN_PX / 2 : READER_MARGIN_PX}px`);
    readerView.renderer.setAttribute("max-inline-size", `${READER_MAX_INLINE}px`);
  } else {
    const size = els.viewer.clientWidth || window.innerWidth;
    const padPx = READER_PAD_REM * rootFontPx() * (spread ? .5 : 1);
    const gapPct = Math.max(1, Math.min(24, (2 * padPx / size) * 100));
    readerView.renderer.setAttribute("gap", `${gapPct}%`);
    readerView.renderer.setAttribute("margin", `${padPx}px`);
    // A huge max-inline-size makes Foliate choose one column. In a spread,
    // offer half the viewport to each page so fill-width still fills the full
    // spread (minus the same small device padding) instead of collapsing back
    // to one oversized page.
    readerView.renderer.setAttribute("max-inline-size", spread ? `${Math.max(1, size / 2 - 1)}px` : "100000px");
  }
}
function applyReaderTheme() {
  els.reader.dataset.readerTheme = readerSettings.theme;
  updateSizeButtons();
  updateSpreadButton();
  updateColumnsButton();
  updateProgressButton();
  updateRefreshButton();
  updateRefreshPanelUI();
  updateProgressUI();
  const dark = readerSettings.theme === "dark";
  els.readerTheme.innerHTML = dark ? MOON_SVG : SUN_SVG;
  if (!readerView) return;
  applyReaderLayout();
  const fontPx = computeReaderFontSize();
  const font = currentReaderFont();
  readerView.renderer.setStyles?.(`
    @namespace xhtml url("http://www.w3.org/1999/xhtml");
    ${font.face}
    html{font-size:${fontPx}px!important;color-scheme:${dark ? "dark" : "light"};background:${dark ? "#000" : "#fff"}!important;color:${dark ? "#fff" : "#000"}!important}
    html,body,body *{-webkit-font-smoothing:antialiased!important;-moz-osx-font-smoothing:grayscale!important;text-rendering:optimizeLegibility!important;font-smooth:always}
    body{font-family:${font.stack}!important;font-size:1rem!important;line-height:${READER_LINE_HEIGHT}!important;background:${dark ? "#000" : "#fff"}!important;color:${dark ? "#fff" : "#000"}!important}
    body *{font-family:${font.stack}!important}
    /* EPUB text can specify its own colors on headings, spans, and other
       descendants. Apply the dark palette to HTML content, leaving artwork
       such as SVG with its own colors. */
    ${dark ? `
      body xhtml|*{color:inherit!important;background-color:transparent!important}
      body xhtml|a:any-link{color:#9ecbff!important}
    ` : ""}
    /* Normalize the book's own font sizes to rem so the measure-based scaling
       actually governs the type; otherwise books with absolute px/pt sizes
       ignore the root font-size and the +/- stepper appears to do nothing. */
    p,li,blockquote,dd,dt,td,th,figcaption,div,span{font-size:1rem!important}
    h1{font-size:1.7rem!important}h2{font-size:1.45rem!important}h3{font-size:1.25rem!important}
    h4{font-size:1.1rem!important}h5,h6{font-size:1rem!important}
    p,li,blockquote,dd{line-height:${READER_LINE_HEIGHT}!important}
    p,li,blockquote,dd{text-align:justify!important;-webkit-hyphens:auto;hyphens:auto}
    /* Foliate sizes the columns. Keep publisher insets out of the prose
       and reset hanging indents with their margins to avoid clipping. */
    body,body :is(article,section,main,div,p){
      margin-inline:0!important;padding-inline:0!important;text-indent:0!important
    }
    body p{margin:0 0 1em!important;padding:0!important}
    body p + p{text-indent:1em!important}
    body,body xhtml|*{word-spacing:normal!important;letter-spacing:normal!important}
    ${dark ? "" : "a{color:#0645ad}"}
    ${highlightRules(dark)}
  `);
  requestAnimationFrame(() => readerView?.renderer?.render?.());
}
function stepFontScale(dir) {
  const next = (readerSettings.fontScale || 1) * (dir > 0 ? FONT_SCALE_STEP : 1 / FONT_SCALE_STEP);
  const clamped = Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, next));
  if (clamped === readerSettings.fontScale) return;
  readerSettings.fontScale = clamped;
  saveReaderSettings();
  applyReaderTheme();
}
// The bottom edge bar is the only tap that toggles the reading menu (chrome).
// Fullscreen is a separate, explicit control so the two can never get out of sync.
function toggleReaderChrome() {
  els.reader.classList.toggle("chrome-hidden");
  if (els.reader.classList.contains("chrome-hidden")) closeReaderPopups();
}
function hideReaderChrome() {
  els.reader.classList.add("chrome-hidden");
  closeReaderPopups();
}
function toggleFullscreen() {
  if (!document.fullscreenEnabled) return;
  if (!document.fullscreenElement) els.reader.requestFullscreen().catch(() => {});
  else document.exitFullscreen().catch(() => {});
}
function updateFullscreenButton() {
  if (els.readerFullscreen) els.readerFullscreen.innerHTML = document.fullscreenElement ? FS_EXIT_SVG : FS_ENTER_SVG;
}
// Page turning is decided in SCREEN space, not by which element caught the tap:
// left PREV_ZONE_FRAC of the window turns back, the rest turns forward. The same
// rule is applied at all three places a tap can land, because in paginated mode
// foliate lays the chapter out as one very wide iframe inset by the reading
// margins:
//   1. .hit.left/.right — overlays over the dead margin gutter. Taps there never
//      reach the iframe, so something host-level has to catch them.
//   2. #epub-viewer — the rest of the non-text space (the gutter is only
//      READER_GAP_PCT/2 per side when constrained, ~2rem when not, and it moves
//      with the layout, so the overlays can't be sized to it reliably).
//   3. the book document itself — see wireReaderInput.
// Case 3 is why the overlays are kept narrow: an overlay wide enough to be a
// comfortable target would sit on top of real text and swallow the press-and-
// hold and drag that dictionary lookup needs, which is exactly what limited
// word selection to the middle of the screen. In-iframe coordinates are in
// chapter-strip space, so they are converted to host space via the frame rect
// (the same conversion evaluateSelection already does for the selection rect) —
// that conversion is correct however foliate has positioned the frame.
// A reliable tap = a short, near-stationary press (synthetic `click` is dropped
// by e-ink WebViews when a tap drifts a pixel, which is why taps "did nothing").
function onReaderTap(el, handler) {
  let sx = 0, sy = 0, st = 0, moved = false, down = false;
  let dictWasOpen = false;
  el.addEventListener("pointerdown", (e) => {
    // A second finger makes it something other than a tap.
    if (!e.isPrimary) { down = false; return; }
    down = true; moved = false; sx = e.clientX; sy = e.clientY; st = Date.now();
    // Captured here because the document-level pointerdown listener closes the
    // definition popover (or annotation sheet) before this pointerup runs — see
    // dictTapConsumed.
    dictWasOpen = readerSheetOpen();
  });
  el.addEventListener("pointermove", (e) => {
    if (down && (Math.abs(e.clientX - sx) > 12 || Math.abs(e.clientY - sy) > 12)) moved = true;
  });
  el.addEventListener("pointerup", (e) => {
    if (!down) return;
    down = false;
    if (moved || Date.now() - st > 500) return;
    handler(e, dictWasOpen);
  });
}
// Was this tap spent dismissing a definition? Host-level taps can't just check
// whether the popover is open now: the document pointerdown listener has already
// closed it by the time pointerup runs, so the tap would look innocent and go on
// to turn the page as well. `dictWasOpen` is the state at pointerdown, which
// keeps the dismissal attributed to the tap that caused it. Taps inside the book
// never reach that listener, so they can pass nothing and be read live.
function dictTapConsumed(dictWasOpen) {
  if (!dictWasOpen && !readerSheetOpen()) return false;
  closeReaderSheets();
  return true;
}
// The first tap dismisses an open definition or an open menu instead of turning,
// so a tap to put something away never also flips the page.
function readerTapConsumed(dictWasOpen) {
  if (dictTapConsumed(dictWasOpen)) return true;
  if (!els.reader.classList.contains("chrome-hidden")) { hideReaderChrome(); return true; }
  return false;
}
// Turn the page for a tap at host x.
function turnAtHostX(hostX) {
  if (hostX < window.innerWidth * PREV_ZONE_FRAC) readerPrev();
  else readerNext();
}
// The top controls are gestures rather than blocking overlays. A short tap is
// still Back (or Bookmark in the upper-right corner), but the book receives
// the pointerdown first, so holding the same word can become a selection.
function topControlTap(hostX, hostY) {
  if (hostY > 64) return false;
  if (hostX >= window.innerWidth - 82) toggleBookmark();
  else leaveReader();
  return true;
}
// Text selected in the book whose sheet is not up yet (it waits for the
// selection to settle).
function bookSelecting() {
  try {
    return readerView.renderer.getContents().some(({ doc }) => { const sel = doc.getSelection(); return !!sel && !sel.isCollapsed; });
  } catch { return false; }
}
function pageTurnTap(e, dictWasOpen) {
  if (dictTapConsumed(dictWasOpen)) return;
  if (topControlTap(e.clientX, e.clientY)) return;
  if (!els.reader.classList.contains("chrome-hidden")) { hideReaderChrome(); return; }
  // A tap beside the text while some of it is selected puts the selection away.
  if (pendingSelection || bookSelecting()) { dropSelection(); return; }
  turnAtHostX(e.clientX);
}
onReaderTap(els.hitLeft, pageTurnTap);
onReaderTap(els.hitRight, pageTurnTap);
// Taps that land on the viewer are in the margin space around the text the
// narrow overlays don't cover; they are already in host coordinates.
onReaderTap(els.viewer, pageTurnTap);
// Foliate listens for touches on the viewer's margins as well as inside the
// book, and snaps to a page whenever one lifts. A tap there has just turned
// the page above, so on a chapter's last page the snap starts a second move
// into the next chapter alongside it (the fault wireReaderInput guards against
// inside the book). A finger that stayed put is kept from Foliate; one that
// travelled is a swipe and is left to it.
{
  let x = 0, y = 0, travelled = false;
  els.viewer.addEventListener("touchstart", (e) => {
    const touch = e.changedTouches[0];
    x = touch?.clientX || 0; y = touch?.clientY || 0;
    travelled = false;
  }, true);
  els.viewer.addEventListener("touchmove", (e) => {
    const touch = e.changedTouches[0];
    if (!touch || Math.abs(touch.clientX - x) > TAP_SLOP_PX || Math.abs(touch.clientY - y) > TAP_SLOP_PX) travelled = true;
  }, true);
  els.viewer.addEventListener("touchend", (e) => { if (!travelled) e.stopPropagation(); }, true);
}
// The top edge bar closes the book. It deliberately skips the chrome-hidden
// dismissal the page-turn edges do: leaving should never cost a second tap.
onReaderTap(els.hitBack, (e, dictWasOpen) => {
  if (dictTapConsumed(dictWasOpen)) return;
  leaveReader();
});
els.hitBack.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); leaveReader(); }
});
// The bottom edge bar is the dedicated reading-menu target.
onReaderTap(els.hitMenu, (e, dictWasOpen) => {
  if (dictTapConsumed(dictWasOpen)) return;
  toggleReaderChrome();
});
els.hitMenu.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleReaderChrome(); }
});
// The bottom-right corner sits inside the right page-turn overlay, so it takes
// the same first-tap dismissals before it starts cycling the progress detail.
onReaderTap(els.readerProgressCycle, (e, dictWasOpen) => {
  if (readerTapConsumed(dictWasOpen)) return;
  cycleProgressMode();
  updateProgressButton();
});
els.readerProgressCycle.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); cycleProgressMode(); updateProgressButton(); }
});
// ---- Dictionary --------------------------------------------------------
// Wire per-chapter input. Text gets the full gesture set: a tap turns the page
// by the same screen-space zone rule as the overlays, while a press-and-hold or
// drag anywhere over the text — including under the prev/next zones — is a
// selection gesture and triggers the word lookup instead.
function wireReaderInput(doc) {
  const selecting = () => { const sel = doc.getSelection(); return !!sel && !sel.isCollapsed; };
  // A finger on the page is one of three things, and only one of them may move
  // the page. A swipe travels before the long press comes due, and is left to
  // Foliate, which scrolls with it and snaps to a page when it lifts. A tap
  // stays put and lifts early; it is HonLib's, turned by the pointerup below
  // (Foliate would snap() on its touchend too, and on a chapter's last page
  // that starts a second section transition alongside ours). A hold is a
  // selection being made or stretched, and it wobbles and drags: let Foliate
  // see that movement and it scrolls the page under the finger, then snaps to
  // the next one on the speed of the lift. So a touch that has been held, that
  // has raised the long-press menu, or that lands while text is selected is
  // withheld from Foliate from then on. Multi-touch stays with the renderer.
  let touchX = 0, touchY = 0, touchAt = 0, touchKind = null;   // "undecided" | "swipe" | "hold"
  // Selecting by touch. Left to the system, a press-and-hold selects a word
  // and a drag stretches it, but the page is never told when the finger lifts
  // from that drag, the system's own bar (Copy, Share, Select all) lands on
  // top of the reader's, and a selection dragged past the last line scrolls
  // the page out from under itself. So where the page can paint a selection
  // for the reader (see holdRange), the reader does the selecting on a
  // touchscreen and the page's own is switched off: every touch reaches these
  // listeners, and there is one selection, not two to keep in step.
  //   - a finger held still on a word selects it, and dragged on from there
  //     stretches the selection to the word it is over;
  //   - with text selected, a finger dragged across the page moves the nearer
  //     end of the selection, and a tap moves the end (see the pointerup).
  const own = canHold(doc);
  let pressTimer = null;
  // What the finger now on the page is doing to the selection: { anchor } for
  // one it is making, from the word it was held on; { end } for one it is
  // adjusting, once it has moved far enough to say which end.
  let drag = null;
  const startSelecting = () => {
    touchKind = "hold";
    // A passage carried over from the page before ends where the finger is,
    // as it would for a tap, and can be dragged on from there.
    if (carrying && pendingSelection?.doc === doc) {
      if (selectToTap(doc, touchX, touchY)) drag = { end: "end" };
      return;
    }
    const word = wordAt(doc, touchX, touchY), index = sectionIndexOf(doc);
    if (!word || index == null) return;
    closeReaderSheets();
    hideReaderChrome();
    pendingSelection = { doc, index, range: word, text: cleanText(word.toString()), savedId: null, held: true, fraction: currentLocation.fraction || 0 };
    showHeld();
    drag = { anchor: word.cloneRange() };
  };
  const stopSelecting = () => {
    clearTimeout(pressTimer);
    // Made or moved: show what goes with the selection as it now stands.
    if ((drag?.anchor || drag?.end) && pendingSelection?.held && pendingSelection.doc === doc) takeSelection(doc, pendingSelection.index, pendingSelection.range, { hold: true });
    drag = null;
  };
  doc.addEventListener("touchstart", (e) => {
    const touch = e.touches.length === 1 ? e.changedTouches[0] : null;
    // More than one finger is the renderer's (a pinch), and not a tap: the
    // first finger's lift must not turn the page while Foliate snaps to one.
    if (!touch) tracking = false;
    touchKind = !touch ? null : selecting() || pendingSelection ? "hold" : "undecided";
    touchX = touch?.clientX || 0;
    touchY = touch?.clientY || 0;
    touchAt = e.timeStamp;
    clearTimeout(pressTimer);
    drag = null;
    if (!touch || !own) return;
    doc.documentElement.style.setProperty("-webkit-user-select", "none");
    doc.documentElement.style.setProperty("user-select", "none");
    const selected = pendingSelection?.held && pendingSelection.doc === doc ? pendingSelection.range : null;
    if (selected) drag = { end: null };
    // Held still on the selection itself, the finger has hold of it and is not
    // starting another.
    if (!selected || !rangeAt(selected, touchX, touchY)) pressTimer = setTimeout(startSelecting, HOLD_MS);
  }, true);
  doc.addEventListener("touchmove", (e) => {
    if (!touchKind) return;
    const touch = e.changedTouches[0];
    const far = !touch || Math.abs(touch.clientX - touchX) > TAP_SLOP_PX || Math.abs(touch.clientY - touchY) > TAP_SLOP_PX;
    // A finger that travels before the hold comes due was never holding.
    if (far && !drag?.anchor) clearTimeout(pressTimer);
    if (touchKind === "undecided") {
      if (selecting() || e.timeStamp - touchAt >= HOLD_MS) touchKind = "hold";
      else if (far) touchKind = "swipe";
    }
    if (touchKind === "swipe") return;
    e.stopImmediatePropagation();
    // What Foliate would have done with it, minus the scrolling: it leaves a
    // zoomed-in page to be panned.
    if (e.cancelable && (window.visualViewport?.scale ?? 1) === 1) e.preventDefault();
    if (!drag || !touch || !pendingSelection?.held) return;
    if (drag.anchor) { dragSelection(doc, touch.clientX, touch.clientY, drag.anchor); return; }
    if (!drag.end && !far) return;
    drag.end ||= nearerEnd(pendingSelection.range, touchX, touchY);
    dragSelection(doc, touch.clientX, touch.clientY, drag.end);
  }, true);
  doc.addEventListener("touchcancel", () => { touchKind = null; stopSelecting(); }, true);
  doc.addEventListener("touchend", (e) => {
    stopSelecting();
    if (!touchKind) return;
    if (touchKind !== "swipe") e.stopImmediatePropagation();
    touchKind = null;
    // A tap while text is selected is spent on the selection (see the pointerup
    // below); the click that would follow it is not wanted as well.
    if (pendingSelection && e.cancelable) e.preventDefault();
  }, true);

  let sx = 0, sy = 0, st = 0, moved = false, held = false, tracking = false;
  doc.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) { tracking = false; return; }
    tracking = true; moved = false; held = false; sx = e.clientX; sy = e.clientY; st = Date.now();
    pressed = { doc, at: st };
    // A mouse selects the way the page does.
    if (e.pointerType === "mouse") { doc.documentElement.style.removeProperty("-webkit-user-select"); doc.documentElement.style.removeProperty("user-select"); }
  }, true);
  // Whatever the press did to the selection, take stock of it once it is over.
  const settle = () => {
    tracking = false;
    pressed = null;
    clearTimeout(dictDebounce);
    dictDebounce = setTimeout(() => evaluateSelection(doc), 250);
  };
  doc.addEventListener("pointercancel", (e) => { if (e.isPrimary) settle(); }, true);
  doc.addEventListener("pointermove", (e) => {
    if (tracking && (Math.abs(e.clientX - sx) > TAP_SLOP_PX || Math.abs(e.clientY - sy) > TAP_SLOP_PX)) moved = true;
  }, true);
  // The long press coming due, by the device's own clock. It says so whether
  // or not it found a word to select, and a press that got this far was never
  // a tap, however soon afterwards the finger lifts.
  doc.addEventListener("contextmenu", () => {
    held = true;
    if (touchKind === "undecided") touchKind = "hold";
  }, true);
  doc.addEventListener("pointerup", (e) => {
    if (!tracking) return;
    tracking = false;
    pressed = null;
    // A drag or long-press is a selection gesture (dictionary), never a tap.
    if (moved || held || Date.now() - st > TAP_MAX_MS) { settle(); return; }
    // And a tap is never a hold: the lift has come first, so the hold that was
    // about to come due must not start a selection on a page being turned.
    clearTimeout(pressTimer);
    // While text is selected, a tap on a word moves the selection's end to it,
    // and a tap on anything else lets the selection go. Either way the tap is
    // spent. (A carried passage is only let go from its Cancel: there, a stray
    // tap would throw away what was selected a page ago.)
    if (pendingSelection?.doc === doc) {
      if (!selectToTap(doc, e.clientX, e.clientY) && !carrying) { closeReaderSheets(); dropSelection(); }
      return;
    }
    if (selecting()) return;
    if (dictTapConsumed()) return;
    const frame = doc.defaultView && doc.defaultView.frameElement;
    const fr = frame ? frame.getBoundingClientRect() : els.viewer.getBoundingClientRect();
    if (topControlTap(fr.left + e.clientX, fr.top + e.clientY)) return;
    if (!els.reader.classList.contains("chrome-hidden")) { hideReaderChrome(); return; }
    // Let foliate handle in-book links.
    if (e.target.closest && e.target.closest("a")) return;
    // A tap on a highlight or underline opens that passage instead of turning.
    const marked = passageAt(doc, e.clientX, e.clientY);
    if (marked) { openPassageView(marked.id); return; }
    // Convert the tap out of chapter-strip space before applying the zone rule.
    turnAtHostX(fr.left + e.clientX);
  }, true);
  doc.addEventListener("selectionchange", () => {
    followSelection(doc);
    clearTimeout(dictDebounce);
    dictDebounce = setTimeout(() => evaluateSelection(doc), 250);
  });
}
// The moment text is selected, and on every change as it is stretched: get out
// of its way. The reading menu sits over the foot of the page, and a sheet
// that is already up keeps to the edge of the selection as it grows.
function followSelection(doc) {
  const sel = doc.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return;
  keepThePage();
  if (!els.reader.classList.contains("chrome-hidden")) hideReaderChrome();
  if (!readerSheetOpen() || (passageSheet && passageSheet.mode !== "new")) return;
  const span = spanInReader(doc, sel.getRangeAt(0).getClientRects());
  if (!span) return;
  sheetSpan = span;
  placeReaderSheets();
}
// ---- Keeping a selection on its page -------------------------------------
// A chapter is laid out as one long strip, a page to a column, and the next
// page's text is the next thing in it. A selection dragged past the last line
// of the page lands in that text, and the browser then scrolls the strip to
// show where the selection has got to: the reader is left between two pages
// with half of the next one selected. Two things stop it. While text is
// selected the strip is put back where it was whenever it is moved, and what
// the reader takes from the page's selection is only the part of it on this
// page (a passage that runs on is carried over by asking; see continuePassage).
// The page's own selection is left as the system made it: rewriting it under a
// finger leaves Android's selection bar on the screen after the selection has
// gone.
function onThePage(doc, range) {
  try {
    const visible = readerView.lastLocation?.range;
    if (!visible || visible.startContainer.ownerDocument !== doc) return range;
    const kept = range.cloneRange();
    if (range.compareBoundaryPoints(Range.START_TO_START, visible) < 0) kept.setStart(visible.startContainer, visible.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, visible) > 0) kept.setEnd(visible.endContainer, visible.endOffset);
    return kept.collapsed ? null : kept;
  } catch { return range; }
}
function keepThePage() {
  if (settledStart == null || !readerView || !bookSelecting()) return;
  try {
    const drift = readerView.renderer.start - settledStart;
    if (Math.abs(drift) < 1) return;
    const back = readerView.book?.dir === "rtl" ? drift : -drift;
    readerView.renderer.scrollBy(back, back);
  } catch {}
}
function cleanText(text) { return String(text).replace(/\s+/g, " ").trim(); }
function sameRange(a, b) {
  try { return a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0; } catch { return false; }
}
// The page's own selection has settled: see what it is now.
function evaluateSelection(doc) {
  const sel = doc.getSelection();
  const text = sel && sel.rangeCount && !sel.isCollapsed ? cleanText(sel.toString()) : "";
  if (!text) {
    // Nothing is selected on the page. That is expected when the reader holds
    // the selection itself, when a passage carried from the page before has
    // had its end tapped, and for the length of a tap that may be about to
    // move the selection (the page let go of it when the mouse went down).
    const tapping = pressed?.doc === doc && Date.now() - pressed.at < TAP_MAX_MS + 250;
    if (pendingSelection && (pendingSelection.held || carrying || tapping)) return;
    closeDictPopover();
    closeSelectionBar();
    if (pendingSelection) dropSelection();
    return;
  }
  const index = sectionIndexOf(doc);
  if (index == null) return;
  let range = sel.getRangeAt(0).cloneRange();
  // A passage carried over from the page before runs on to the end of
  // whatever has been selected on this one. Anything else stays on its page.
  if (carrying && pendingSelection?.doc === doc) range.setStart(pendingSelection.range.startContainer, pendingSelection.range.startOffset);
  else range = onThePage(doc, range);
  if (!range) return;
  // Unless it is the selection already in hand (one the reader set itself).
  if (!(pendingSelection?.doc === doc && sameRange(range, pendingSelection.range))) takeSelection(doc, index, range);
}
// ---- The reader's own selection -------------------------------------------
// A selection the reader holds is painted by the page as a highlight (see
// highlightRules) and is not the page's selection at all: nothing of the
// system's, handles or Copy bar, comes with it. A finger's selection is made
// this way from the start (see wireReaderInput). A mouse's is the page's own,
// which is where Copy looks for it, until a tap moves it.
function canHold(doc) { return !!doc.defaultView?.CSS?.highlights && !!doc.defaultView.Highlight; }
function holdRange(doc, range) {
  if (heldTint) { heldTint.set.delete(heldTint.range); heldTint = null; }
  if (!range) return;
  const registry = doc.defaultView.CSS.highlights;
  let set = registry.get(SELECTION_TINT);
  // Over any highlight already on the same words.
  if (!set) { set = new doc.defaultView.Highlight(); set.priority = 1; registry.set(SELECTION_TINT, set); }
  set.add(range);
  heldTint = { set, range };
}
function showHeld() {
  const held = pendingSelection?.held ? pendingSelection : null;
  holdRange(held?.doc, held?.range);
}
// A single word (surrounding punctuation stripped) is looked up; anything
// more is a passage to annotate.
// Accented letters count, and the server (_is_dictionary_word) draws the same line.
function wordToLookUp(text) {
  const word = text.normalize("NFC").replace(/^[^\p{Script=Latin}]+|[^\p{Script=Latin}]+$/gu, "");
  return /^\p{Script=Latin}[\p{Script=Latin}'-]*$/u.test(word) && word.length <= 64 ? word : null;
}
// Make `range` the selection being worked on and show the sheet that goes with
// it: a definition for a single word, the annotation bar for anything more.
// `hold` is for a range the reader worked out itself, which it then holds;
// `show` has the page select it instead where the reader can't.
function takeSelection(doc, index, range, { hold = false, show = false } = {}) {
  const text = cleanText(range.toString());
  if (!text) return false;
  const held = hold && canHold(doc);
  pendingSelection = { doc, index, range, text, savedId: null, held, fraction: carrying && pendingSelection ? pendingSelection.fraction : currentLocation.fraction || 0 };
  showHeld();
  try {
    if (held) doc.getSelection().removeAllRanges();
    else if (show) doc.getSelection().setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
  } catch {}
  sheetSpan = spanInReader(doc, range.getClientRects());
  const word = carrying ? null : wordToLookUp(text);
  if (word) { closePassageSheet(); lookupWord(word); return true; }
  closeDictPopover();
  openSelectionBar();
  return true;
}
function dropSelection() {
  pendingSelection = null;
  carrying = false;
  showHeld();
  try { readerView?.deselect(); } catch {}
}
// ---- Moving the selection with a tap or a drag ---------------------------
// With text selected, a tap on a word ends the selection at that word, whether
// that stretches it or cuts it short, and a tap on a word before it starts it
// there. A finger dragged across the page takes the nearer end of the
// selection to the word it is over.
function caretAt(doc, x, y) {
  if (doc.caretPositionFromPoint) {
    const at = doc.caretPositionFromPoint(x, y);
    return at && { node: at.offsetNode, offset: at.offset };
  }
  const at = doc.caretRangeFromPoint?.(x, y);
  return at && { node: at.startContainer, offset: at.startOffset };
}
// The word at a point of the page, as a range; null where there isn't one.
function wordAt(doc, x, y) {
  const at = caretAt(doc, x, y);
  if (!at || at.node.nodeType !== Node.TEXT_NODE) return null;
  const text = at.node.data;
  let start = at.offset, end = at.offset;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  if (start === end) return null;
  const range = doc.createRange();
  range.setStart(at.node, start);
  range.setEnd(at.node, end);
  // The caret goes to the nearest text from anywhere on the page. Only a tap
  // on the word itself counts, give or take the space between two lines.
  return rangeAt(range, x, y) ? range : null;
}
// Is a point on some text, give or take the space between two lines?
function rangeAt(range, x, y) {
  return [...range.getClientRects()].some((r) => x >= r.left - 6 && x <= r.right + 6 && y >= r.top - r.height * 0.35 && y <= r.bottom + r.height * 0.35);
}
// The selection with one end moved to `word`: null if that end can't go there
// (it would pass the other end).
function rangeMovedTo(range, word, end) {
  const moved = range.cloneRange();
  try {
    if (end === "end") {
      if (word.compareBoundaryPoints(Range.START_TO_START, range) < 0) return null;
      moved.setEnd(word.endContainer, word.endOffset);
    } else {
      if (word.compareBoundaryPoints(Range.END_TO_END, range) > 0) return null;
      moved.setStart(word.startContainer, word.startOffset);
    }
  } catch { return null; }
  return moved;
}
function selectToTap(doc, x, y) {
  const pending = pendingSelection, word = wordAt(doc, x, y);
  if (!word) return false;
  // At or after the selection's first word, the tapped word is its new last
  // word. Before it, its new first.
  const range = rangeMovedTo(pending.range, word, "end") || rangeMovedTo(pending.range, word, "start");
  return !!range && takeSelection(doc, pending.index, range, { hold: true, show: true });
}
// Which end of the selection a finger put down at a point has hold of: the
// nearer one.
function nearerEnd(range, x, y) {
  const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
  if (!rects.length) return "end";
  const first = rects[0], last = rects[rects.length - 1];
  const toStart = Math.hypot(x - first.left, y - (first.top + first.bottom) / 2);
  const toEnd = Math.hypot(x - last.right, y - (last.top + last.bottom) / 2);
  return toStart < toEnd ? "start" : "end";
}
// The finger has moved, and the selection goes with it to the word it is over.
// `to` is the end of the selection the finger has hold of, or, for a selection
// being made, the word it was started on: the selection then runs from that
// word to this one, whichever way round they are. Only the selection is
// redrawn as it goes, and the words quoted in the bar; the sheet is put right
// when the finger lifts.
function dragSelection(doc, x, y, to) {
  const pending = pendingSelection, word = wordAt(doc, x, y);
  if (!word) return;
  let range = null;
  if (typeof to === "string") range = rangeMovedTo(pending.range, word, to);
  else {
    range = to.cloneRange();
    if (word.compareBoundaryPoints(Range.START_TO_START, to) < 0) range.setStart(word.startContainer, word.startOffset);
    else range.setEnd(word.endContainer, word.endOffset);
  }
  if (!range || sameRange(range, pending.range)) return;
  pending.range = range;
  pending.text = cleanText(range.toString());
  showHeld();
  const quote = passageSheet?.mode === "new" ? els.passageSheet.querySelector(".ps-quote") : null;
  if (quote) quote.textContent = quoteOf(pending.text);
}
// ---- Where the sheets sit ----------------------------------------------
// The definition and annotation sheets sit beside the text they are about,
// where the eye and the thumb already are, and never on it. Over it for
// choice: a selection is stretched by tapping a word further on (see
// selectToTap), so the lines after it are the ones to leave uncovered. With
// nothing on the page to sit beside, they dock at the foot of the screen.
const SHEET_EDGE_PX = 12;
// The gap left between a passage and a sheet over it, and the wider one left
// when the sheet has to go under: three lines or so, still there to be tapped.
const SHEET_OVER_PX = 10, SHEET_UNDER_PX = 96;
// Top and bottom, in the reader's coordinates, of the part of some text that
// is on the page showing. `rects` are in the coordinates of `doc`, whose frame
// holds the whole chapter side by side, a page to a column.
function spanInReader(doc, rects) {
  const frame = doc?.defaultView?.frameElement;
  if (!frame) return null;
  const at = frame.getBoundingClientRect(), reader = els.reader.getBoundingClientRect();
  let top = Infinity, bottom = -Infinity;
  for (const r of rects) {
    if (at.left + r.right <= reader.left || at.left + r.left >= reader.right) continue;   // on another page
    top = Math.min(top, at.top + r.top - reader.top);
    bottom = Math.max(bottom, at.top + r.bottom - reader.top);
  }
  return top <= bottom ? { top, bottom } : null;
}
function markSpan(id) {
  const mark = markRects.get(id);
  return mark ? spanInReader(mark.doc, mark.rects) : null;
}
// `atTop` forces the top edge: the tools that bring up a keyboard sit there,
// where the keyboard can't cover them.
function placeReaderSheet(el, atTop = false) {
  if (el.classList.contains("hidden")) return;
  const reader = els.reader.getBoundingClientRect();
  // The highest it may sit: below the visit strip when there is one.
  const first = els.viewer.getBoundingClientRect().top - reader.top + SHEET_EDGE_PX;
  let top = atTop ? first : null;
  if (top == null && sheetSpan) {
    const height = el.offsetHeight, last = reader.height - SHEET_EDGE_PX - height;
    const over = sheetSpan.top - SHEET_OVER_PX - height, under = sheetSpan.bottom + SHEET_UNDER_PX;
    if (over >= first) top = over;
    else if (under <= last) top = under;
    // Not that much room beneath: as far down as there is, if that clears it.
    else if (sheetSpan.bottom + SHEET_OVER_PX <= last) top = last;
    else {
      // A passage that leaves no room either side: the edge that covers less of it.
      const covered = (from) => Math.max(0, Math.min(from + height, sheetSpan.bottom) - Math.max(from, sheetSpan.top));
      top = covered(first) < covered(last) ? first : last;
    }
  }
  el.classList.toggle("placed", top != null);
  el.style.top = top == null ? "" : `${Math.round(top)}px`;
}
function placeReaderSheets() {
  placeReaderSheet(els.dictPopover);
  placeReaderSheet(els.passageSheet, passageSheet?.tool === "tag" || passageSheet?.tool === "note");
}
async function lookupWord(word) {
  const reqId = ++dictReqId;
  showDictPopover(`<div class="dict-word">${escapeHtml(word)}</div><div class="dict-status">Looking up…</div>`);
  let data;
  try { data = await api(`/api/dictionary/${encodeURIComponent(word.toLowerCase())}`); }
  catch { if (reqId === dictReqId) showDictPopover(`<div class="dict-word">${escapeHtml(word)}</div><div class="dict-status">Couldn't reach the dictionary.</div>`); return; }
  if (reqId !== dictReqId) return; // a newer selection superseded this lookup
  // Wiktionary often gives an inflected word only a circular-looking note such
  // as "plural of refraction". Follow that lemma once and show its substantive
  // entry instead. Only replace an entry when all of its definitions agree
  // that it is the same plural form, so ordinary senses ending in "s" remain.
  const lemma = dictionaryLemma(data);
  if (lemma && lemma.toLowerCase() !== word.toLowerCase()) {
    try {
      const base = await api(`/api/dictionary/${encodeURIComponent(lemma.toLowerCase())}`);
      if (reqId !== dictReqId) return;
      if (base && !base.notFound && (base.meanings || []).length) data = base;
    } catch {}
  }
  if (!data || data.notFound || !(data.meanings || []).length) {
    showDictPopover(`<div class="dict-word">${escapeHtml(word)}</div><div class="dict-status">No definition found.</div>`);
    return;
  }
  const head = `<div class="dict-word">${escapeHtml(data.word || word)}${data.phonetic ? `<span class="dict-phonetic">${escapeHtml(data.phonetic)}</span>` : ""}</div>`;
  // Keep the sheet glanceable without touch scrolling: show the lead
  // definition for each of the first few parts of speech.
  const body = data.meanings.slice(0, 4).map((m) =>
    `${m.partOfSpeech ? `<div class="dict-pos">${escapeHtml(m.partOfSpeech)}</div>` : ""}<ol class="dict-defs">${(m.definitions || []).slice(0, 1).map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ol>`
  ).join("");
  const attribution = data.sourceUrl
    ? `<div class="dict-attribution">From <a href="${escapeHtml(data.sourceUrl)}" target="_blank" rel="noopener noreferrer">Wiktionary</a>, via <a href="https://freedictionaryapi.com/" target="_blank" rel="noopener noreferrer">FreeDictionaryAPI.com</a> under <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>.</div>`
    : "";
  showDictPopover(head + body + attribution);
}
function dictionaryLemma(data) {
  const definitions = (data?.meanings || []).flatMap((m) => m.definitions || []).filter(Boolean);
  if (!definitions.length) return null;
  const lemmas = definitions.map((definition) => {
    const text = String(definition).trim();
    return text.match(/^plural(?:\s+form)?\s+of\s+[“"']?(\p{Script=Latin}[\p{Script=Latin}'-]*)/iu)?.[1]
      || text.match(/^(\p{Script=Latin}[\p{Script=Latin}'-]*),?\s+plural\b/iu)?.[1]
      || null;
  });
  return lemmas.every(Boolean) && new Set(lemmas.map((x) => x.toLowerCase())).size === 1 ? lemmas[0] : null;
}
function showDictPopover(html) {
  // Save keeps the word as a passage. Offered whenever there is a selection to
  // keep, whatever the lookup itself comes back with.
  const save = pendingSelection && currentBook
    ? `<button class="dict-save" type="button"${pendingSelection.savedId ? " disabled" : ""}>${pendingSelection.savedId ? "Saved" : "Save"}</button>` : "";
  // The way from a word to a passage: the tap that would extend it.
  const hint = pendingSelection ? `<div class="dict-hint">Tap another word to select through to it.</div>` : "";
  els.dictPopover.innerHTML = `<button class="dict-close" type="button" aria-label="Close definition">Done</button>${save}${html}${hint}`;
  els.dictPopover.classList.toggle("can-save", !!save);
  els.dictPopover.classList.remove("hidden");
  placeReaderSheets();
  // Done puts the word away too: left selected, it would go on taking taps.
  els.dictPopover.querySelector(".dict-close").addEventListener("click", () => { closeDictPopover(); dropSelection(); });
  els.dictPopover.querySelector(".dict-save")?.addEventListener("click", saveDictWord);
}
// Bump the request id so any in-flight lookup is ignored when it returns.
function closeDictPopover() { dictReqId++; clearTimeout(dictDebounce); els.dictPopover.classList.add("hidden"); }
// ---- Annotations -------------------------------------------------------
// Selecting more than a word brings up the annotation bar: Highlight,
// Underline, Tag, Note. Any of them saves the passage on the spot (it is on
// record, drawn on the page and filed before the tap returns) and then turns
// the bar into that passage's sheet. Tapping a mark later opens the same sheet.
function readerSheetOpen() { return !els.dictPopover.classList.contains("hidden") || !!passageSheet; }
// Both sheets, and with them any selection one of them was about.
function closeReaderSheets() { closeDictPopover(); closePassageSheet(); if (pendingSelection) dropSelection(); }
function closeSelectionBar() { if (passageSheet?.mode === "new") closePassageSheet(); }
function sectionIndexOf(doc) {
  try { return readerView.renderer.getContents().find((c) => c.doc === doc)?.index ?? null; } catch { return null; }
}
// A little of the text either side of a passage. Not shown anywhere yet; kept
// so a passage can be found again if a new edition of its book shifts the CFI.
function selectionContext(range, span = 120) {
  try {
    const doc = range.startContainer.ownerDocument;
    const before = doc.createRange(), after = doc.createRange();
    before.selectNodeContents(doc.body); before.setEnd(range.startContainer, range.startOffset);
    after.selectNodeContents(doc.body); after.setStart(range.endContainer, range.endOffset);
    const clean = (s) => s.replace(/\s+/g, " ");
    return { before: clean(before.toString()).slice(-span).trimStart(), after: clean(after.toString()).slice(0, span).trimEnd() };
  } catch { return { before: "", after: "" }; }
}
// The library reports a series position as the text the EPUB holds ("2", "2.0").
function seriesIndexOf(book) {
  const raw = book.series_index;
  const n = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) ? n : null;
}
// Save the pending selection as a passage. Returns { passage, created, first,
// prompt }: `created` is false when the selection was already a passage,
// `first` is the journal created for the very first highlight, `prompt` says
// the book is in no journal and the reader hasn't yet been asked about it.
function capturePassage(style, { keepSelection = false } = {}) {
  const pending = pendingSelection;
  if (!pending || !currentBook || !readerView) return null;
  let cfi;
  try { cfi = readerView.getCFI(pending.index, pending.range); } catch { return null; }
  const key = store.bookKey(currentBook);
  // Marking exactly what an existing passage covers opens that one rather than
  // stacking a second on top of it.
  let passage = store.passagesForBook(key).find((p) => p.source?.cfi === cfi);
  let first = null, prompt = false;
  const created = !passage;
  if (!passage) {
    const filing = store.filingFor(currentBook);
    const clubId = currentBook.club_id || store.clubJournalForBook(currentBook)?.club_id;
    let tocItem = null;
    try { tocItem = readerView.getProgressOf(pending.index, pending.range)?.tocItem; } catch {}
    passage = store.savePassage({
      id: store.newId(),
      deleted: false,
      text: pending.text,
      context: selectionContext(pending.range),
      note: "",
      tags: [],
      style,
      journals: filing.journals,
      source: {
        book_key: key,
        book_id: currentBook.id,
        ...(clubId ? { club_id: clubId } : {}),
        title: currentBook.title || "",
        author: currentBook.author || "",
        series: store.bookSeries(currentBook),
        series_index: seriesIndexOf(currentBook),
        chapter: tocItem ? tocItemLabel(tocItem) : "",
        cfi,
        percent: pending.fraction ?? (currentLocation.fraction || 0),
      },
    });
    first = filing.first;
    prompt = !clubId && !filing.journals.length && !filingDismissed(key);
  }
  if (!keepSelection) dropSelection();
  return { passage, created, first, prompt };
}
// Save on the definition sheet: the word becomes a passage and the definition
// stays up. Only a book that is in no journal yet interrupts, once, to ask
// where it should be collected.
function saveDictWord() {
  const pending = pendingSelection;
  const result = capturePassage({ highlight: lastStyle().highlight, underline: null }, { keepSelection: true });
  if (!result) return;
  if (result.prompt) { openPassageSheet(result.passage.id, "file"); return; }
  pending.savedId = result.passage.id;
  const button = els.dictPopover.querySelector(".dict-save");
  if (button) { button.textContent = "Saved"; button.disabled = true; }
}

// Drawing. foliate hands back the passage's range; the mark is built from the
// rectangles of its text, line by line, so a highlight covers the words and not
// the whole block of any paragraph the range happens to enclose.
const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
  return el;
}
function lineRects(range) {
  const doc = range.startContainer.ownerDocument;
  const found = [];
  const add = (node) => {
    const r = doc.createRange();
    r.selectNodeContents(node);
    if (node === range.startContainer) r.setStart(node, range.startOffset);
    if (node === range.endContainer) r.setEnd(node, range.endOffset);
    for (const rect of r.getClientRects()) if (rect.width > 0.5 && rect.height > 0.5) found.push(rect);
  };
  const root = range.commonAncestorContainer;
  if (root.nodeType === 3) add(root);
  else {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (range.intersectsNode(node)) add(node);
  }
  // Join the pieces of one line (a word in italics is its own rectangle) so the
  // highlight is one clean bar and an underline doesn't break mid-line.
  const lines = [];
  for (const r of found) {
    const line = lines.find((l) =>
      Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top) > Math.min(l.bottom - l.top, r.height) * 0.6
      && r.left <= l.right + 3 && r.right >= l.left - 3);
    if (line) {
      line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom);
    } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  return lines;
}
function underlineEl(style, r, ink) {
  const y = r.bottom - 1.5;
  const line = (at, attrs = {}) => svgEl("line", { x1: r.left, x2: r.right, y1: at, y2: at, stroke: ink, "stroke-width": 2, ...attrs });
  if (style === "dashed") return line(y, { "stroke-dasharray": "7 4" });
  if (style === "dotted") return line(y, { "stroke-width": 2.5, "stroke-dasharray": "0.1 5", "stroke-linecap": "round" });
  if (style === "double") {
    const g = svgEl("g");
    g.append(line(y + 0.5, { "stroke-width": 1.25 }), line(y - 2.5, { "stroke-width": 1.25 }));
    return g;
  }
  if (style === "wavy") {
    const half = 3.5, waves = Math.max(1, Math.round((r.right - r.left) / (half * 2)));
    const step = (r.right - r.left) / (waves * 2);
    let d = `M${r.left} ${y}`;
    for (let i = 0; i < waves * 2; i++) d += ` q${step / 2} ${i % 2 ? 2.5 : -2.5} ${step} 0`;
    return svgEl("path", { d, fill: "none", stroke: ink, "stroke-width": 1.5 });
  }
  return line(y);
}
// The tint of a highlight belongs behind the letters. The book's own document
// can put it there: a passage's range is registered as a CSS highlight, and the
// page paints the tint and then the text on it, as it does a selection. On the
// black page the same rule turns the letters dark, so the passage reads
// inverted; a tint dark enough to leave white letters readable cannot be seen
// at all on e-ink. The rules themselves are part of the reader's stylesheet
// (see highlightRules).
// Passage id -> { set, range }: the highlight a passage's range was added to.
const tints = new Map();
const SELECTION_TINT = "honlib-selection";
function highlightRules(dark) {
  return store.HIGHLIGHTS.map((h) => `::highlight(honlib-${h.id}){background-color:${h.color};color:#000}`).join("")
    // A selection the reader is holding: the page's colours, reversed.
    + `::highlight(${SELECTION_TINT}){background-color:${dark ? "#fff" : "#000"};color:${dark ? "#000" : "#fff"}}`;
}
// Tint `range` in the colour `colorId`, or clear the passage's tint when there
// is none. False when this document cannot paint highlights itself.
function tintPassage(id, doc, range, colorId) {
  const old = tints.get(id);
  if (old) { old.set.delete(old.range); tints.delete(id); }
  if (!range || !colorId) return true;
  const view = doc?.defaultView, registry = view?.CSS?.highlights;
  if (!registry || !view.Highlight) return false;
  const name = `honlib-${colorId}`;
  let set = registry.get(name);
  if (!set) { set = new view.Highlight(); registry.set(name, set); }
  set.add(range);
  tints.set(id, { set, range });
  return true;
}
// Where the document can't, the tint is drawn over the page and blended into
// it: multiplied on a white page, so the letters stay black, and "difference"
// on a black one, for the same inverted passage. That depends on the browser
// compositing the overlay together with the page beneath it; when it doesn't,
// the tint lands on top of the words, opaque. Without blending at all, fall
// back to a translucent wash.
const CAN_BLEND = typeof CSS !== "undefined" && CSS.supports?.("mix-blend-mode", "multiply") && CSS.supports?.("mix-blend-mode", "difference");
function passageMark(_rects, { id, doc, range }) {
  const g = svgEl("g");
  let rects = [];
  try { rects = lineRects(range); } catch {}
  markRects.set(id, { doc, rects });
  const p = store.passage(id);
  if (!p) { tintPassage(id); return g; }
  const dark = readerSettings.theme === "dark";
  const highlight = store.highlightById(p.style?.highlight);
  if (!tintPassage(id, doc, highlight && range, highlight?.id) && highlight) {
    const fill = svgEl("g", { fill: highlight.color });
    if (CAN_BLEND) fill.style.mixBlendMode = dark ? "difference" : "multiply";
    else fill.style.opacity = dark ? "0.6" : "0.4";
    for (const r of rects) fill.append(svgEl("rect", { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top }));
    g.append(fill);
  }
  if (store.underlineById(p.style?.underline)) {
    // Ink against whatever is behind it: white on the bare black page, black
    // everywhere else, including on a highlight in the dark theme.
    const ink = dark && !highlight ? "#fff" : "#000";
    for (const r of rects) g.append(underlineEl(p.style.underline, r, ink));
  }
  return g;
}
function bookPassages() {
  if (!currentBook) return [];
  return [...store.passagesForBook(store.bookKey(currentBook)), ...store.partnerPassagesForBook(currentBook)]
    .filter((p) => p.source?.cfi);
}
function bookMarks() {
  // The renderer has one mark per range. Prefer the reader's own mark when
  // both members highlighted exactly the same words; list both in Passages.
  const byCfi = new Map();
  for (const p of bookPassages()) {
    if (!p.club_author || !byCfi.has(p.source.cfi)) byCfi.set(p.source.cfi, p);
  }
  return [...byCfi.values()];
}
function drawMark(p) {
  drawnMarks.set(p.id, { cfi: p.source.cfi, sig: JSON.stringify(p.style || {}) });
  Promise.resolve().then(() => readerView?.addAnnotation({ value: p.source.cfi, id: p.id })).catch(() => {});
}
function drawSectionMarks(index) {
  // Rectangles recorded for a section that has since been unloaded are dead.
  for (const [id, mark] of markRects) if (!mark.doc?.defaultView) { markRects.delete(id); tints.delete(id); }
  for (const p of bookMarks()) {
    let section = null;
    try { section = readerView.resolveCFI(p.source.cfi)?.index; } catch {}
    if (section === index) drawMark(p);
  }
}
// Bring the page in line with the store: draw what is new or restyled, remove
// what is gone. Runs on every change, local or from another device.
function syncMarks() {
  if (!readerView || !currentBook) return;
  const wanted = new Map(bookMarks().map((p) => [p.id, p]));
  const erased = new Set();
  for (const [id, drawn] of drawnMarks) {
    if (wanted.get(id)?.source.cfi === drawn.cfi) continue;
    drawnMarks.delete(id);
    markRects.delete(id);
    tintPassage(id);
    erased.add(drawn.cfi);
    Promise.resolve().then(() => readerView?.deleteAnnotation({ value: drawn.cfi })).catch(() => {});
  }
  for (const [id, p] of wanted) {
    // foliate keys a mark by its CFI. Two devices can each mark the very same
    // range, so erasing one passage's mark may have erased another's with it.
    if (erased.has(p.source.cfi) || drawnMarks.get(id)?.sig !== JSON.stringify(p.style || {})) drawMark(p);
  }
}
// The passage under a point of a loaded section, if any. Where marks overlap,
// the smaller one wins: it is the one that can't be reached any other way.
function passageAt(doc, x, y) {
  let best = null, bestArea = Infinity;
  for (const [id, mark] of markRects) {
    if (mark.doc !== doc) continue;
    if (!mark.rects.some((r) => x >= r.left && x <= r.right && y >= r.top - 2 && y <= r.bottom + 2)) continue;
    const area = mark.rects.reduce((sum, r) => sum + (r.right - r.left) * (r.bottom - r.top), 0);
    const p = store.passage(id);
    if (p && area < bestArea) { best = p; bestArea = area; }
  }
  return best;
}

// The sheet.
const SHEET_TOOLS = [["highlight", "Highlight"], ["underline", "Underline"], ["tag", "Add tag"], ["note", "Add note"]];
// The bar offered for a selection. A tap on the page moves the selection
// rather than dismissing the bar, so the bar carries its own way out.
function showNewSheet(html) {
  closePassageSheet();
  passageSheet = { mode: "new" };
  els.passageSheet.innerHTML = html;
  els.passageSheet.classList.remove("hidden");
  placeReaderSheets();
}
// A long passage is quoted by where it starts and where it now ends.
function quoteOf(text) { return text.length <= 140 ? text : `${text.slice(0, 70).trimEnd()} … ${text.slice(-60).trimStart()}`; }
function openSelectionBar() {
  showNewSheet(`<div class="ps-head"><div class="ps-quote">${escapeHtml(quoteOf(pendingSelection.text))}</div><button type="button" class="ps-close" data-ps-close>Cancel</button></div>` +
    `<div class="ps-bar">${SHEET_TOOLS.map(([tool, label]) => `<button type="button" data-ps-new="${tool}">${label}</button>`).join("")}</div>` +
    (reachesPageEnd(pendingSelection) ? `<button type="button" class="ps-continue" data-ps-continue>Continue on next page</button>` : "") +
    `<div class="ps-status">Tap a word to end the passage there.</div>`);
}
// ---- A passage that runs on to the next page ---------------------------
// The page never turns under a selection (see ownPageTurns), so a passage that
// crosses the page break is carried across on request. Selecting to the foot
// of the page offers "Continue on next page"; that turns the page and asks for
// the last word of the passage, by the same tap that moves a selection's end
// on one page (see selectToTap).
function reachesPageEnd(pending) {
  try {
    const visible = readerView.lastLocation?.range, renderer = readerView.renderer;
    if (!visible || visible.endContainer.ownerDocument !== pending.doc) return false;
    // The first and last pages of a section's strip are blank, for the turn
    // into its neighbours. A passage cannot leave its section.
    if (renderer.page >= renderer.pages - 2) return false;
    if (pending.range.compareBoundaryPoints(Range.END_TO_END, visible) >= 0) return true;
    const lastLine = (range) => [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5).pop();
    const end = lastLine(pending.range), foot = lastLine(visible);
    // On the page's last line: level with it, and in the same column.
    return !!end && !!foot && Math.abs(end.left - foot.left) < renderer.size && end.bottom > foot.top + 1;
  } catch { return false; }
}
function continuePassage() {
  if (!pendingSelection || !readerView) return;
  carrying = true;
  // The relocation this causes opens the carry bar on the new page.
  turnPage(() => readerView.next());
}
function openCarryBar() {
  const text = pendingSelection.text;
  showNewSheet(`<div class="ps-head"><div class="ps-quote">${escapeHtml(text.length > 140 ? `${text.slice(0, 140).trimEnd()}…` : text)}</div><button type="button" class="ps-close" data-ps-close>Cancel</button></div>` +
    `<div class="ps-status">Tap the last word of the passage.</div>`);
}
function captureFromBar(tool) {
  const last = lastStyle();
  const style = tool === "underline" ? { highlight: null, underline: last.underline } : { highlight: last.highlight, underline: null };
  const result = capturePassage(style);
  if (!result) { closePassageSheet(); return; }
  // Already a passage: show it, as a tap on its mark would.
  if (!result.created) { openPassageView(result.passage.id); return; }
  // An uncovered book asks where to file first, then carries on to the tool
  // that was tapped.
  if (result.prompt) openPassageSheet(result.passage.id, "file", { then: tool });
  else openPassageSheet(result.passage.id, tool, { notice: result.first ? `Saved to ${result.first.name}.` : "" });
}
// A passage made earlier opens to be read, not edited: its text and note, the
// way to it in its journal, and "Edit annotation" for the tools. Editing is one
// more tap away, so that a stray tap on a mark can't restyle or delete it.
function openPassageView(id) {
  closeReaderSheets();
  if (!store.passage(id)) return;
  sheetSpan = markSpan(id) || sheetSpan;
  passageSheet = { mode: "view", id };
  els.passageSheet.innerHTML = `<div class="ps-head"><div class="ps-quote"></div><button type="button" class="ps-close" data-ps-close>Done</button></div>` +
    `<div class="ps-note"></div><div class="ps-bar"></div><div class="ps-status"></div>`;
  els.passageSheet.classList.remove("hidden");
  updatePassageSheet();
}
function refusedText(p) {
  const reason = store.refusedReason("passages", p.id);
  return reason ? `Not saved on the server (${reason}). Kept on this device only.` : "";
}
function passageJournalNames(p) { return store.journalIdsOf(p).map((id) => store.journal(id).name); }
function updatePassageView(p) {
  const set = (el, html) => { if (el.innerHTML !== html) el.innerHTML = html; };
  set(els.passageSheet.querySelector(".ps-quote"), quoteHtml(p, 140));
  els.passageSheet.querySelector(".ps-note").textContent = p.note || "";
  // One way in per journal the passage is in; Unfiled when it is in none.
  const ids = store.journalIdsOf(p);
  const links = !ids.length ? [[UNFILED, "View in Unfiled"]]
    : ids.length === 1 ? [[ids[0], "View in journal"]]
    : ids.map((id) => [id, `View in ${store.journal(id).name}`]);
  set(els.passageSheet.querySelector(".ps-bar"),
    links.map(([id, label]) => `<button type="button" data-ps-journal="${escapeHtml(id)}">${escapeHtml(label)}</button>`).join("") +
    (p.club_author ? "" : `<button type="button" data-ps-edit>Edit annotation</button>`));
  const names = passageJournalNames(p);
  const details = [store.passageAuthor(p), names.length ? `In ${names.join(", ")}` : "Unfiled", store.styleLabel(p.style), ...(p.tags || []).map((t) => `#${t}`)];
  els.passageSheet.querySelector(".ps-status").textContent = [refusedText(p), ...details].filter(Boolean).join(" · ");
}
// The journal opens over the page, on this passage. The book stays open
// underneath, at the same place, and going back uncovers it.
function viewInJournal(passageId, journalId) {
  closePassageSheet();
  closeReaderPopups();
  openJournal(journalId, { focus: passageId, overReader: true });
}
function openPassageSheet(id, tool = null, { notice = "", then = null } = {}) {
  if (store.passage(id)?.club_author) { openPassageView(id); return; }
  closeReaderSheets();
  if (!store.passage(id)) return;
  // A passage made a moment ago is not drawn yet; it is where the selection was.
  sheetSpan = markSpan(id) || sheetSpan;
  passageSheet = { mode: "edit", id, tool: null, handle: null, notice, then };
  els.passageSheet.innerHTML = `<div class="ps-head"><div class="ps-quote"></div><button type="button" class="ps-close" data-ps-close>Done</button></div>` +
    // With more than one journal, which of them this passage is in is a choice.
    `<div class="ps-bar">${SHEET_TOOLS.map(([name]) => `<button type="button" data-ps-tool="${name}"></button>`).join("")}${
      store.journals().length > 1 ? `<button type="button" data-ps-tool="journals"></button>` : ""}<button type="button" data-ps-delete>Delete</button></div>` +
    `<div class="ps-panel hidden"></div><div class="ps-status"></div>`;
  els.passageSheet.classList.remove("hidden");
  updatePassageSheet();
  if (tool) setSheetTool(tool);
}
function closePassageSheet() {
  const sheet = passageSheet;
  if (!sheet) return;
  const hadFocus = els.passageSheet.contains(document.activeElement);
  passageSheet = null;
  sheet.handle?.commit?.();
  els.passageSheet.classList.add("hidden");
  els.passageSheet.innerHTML = "";
  // Hand the keyboard back to the book, or hardware page-turn keys go nowhere.
  if (hadFocus) { try { readerView?.renderer?.focusView?.(); } catch {} }
}
// Refresh the sheet's labels in place. The buttons themselves are never
// replaced, so a change landing mid-tap can't swallow the tap.
function updatePassageSheet() {
  const sheet = passageSheet;
  if (!sheet || sheet.mode === "new") return;
  const p = store.passage(sheet.id);
  if (!p) { closePassageSheet(); return; }
  if (sheet.mode === "view") { updatePassageView(p); placeReaderSheets(); return; }
  const h = store.highlightById(p.style?.highlight), u = store.underlineById(p.style?.underline);
  const labels = {
    highlight: h ? `<span class="ps-swatch" style="background:${h.color}"></span>${escapeHtml(h.label)}` : "Highlight",
    underline: u ? `<span class="ps-line ul-${u.id}">${escapeHtml(u.label)}</span>` : "Underline",
    tag: (p.tags || []).length ? `Tags (${p.tags.length})` : "Add tag",
    note: p.note ? "Edit note" : "Add note",
    journals: store.journalIdsOf(p).length ? `Journals (${store.journalIdsOf(p).length})` : "Add to journal",
  };
  const set = (el, html) => { if (el.innerHTML !== html) el.innerHTML = html; };
  set(els.passageSheet.querySelector(".ps-quote"), quoteHtml(p, 140));
  for (const button of els.passageSheet.querySelectorAll("[data-ps-tool]")) {
    set(button, labels[button.dataset.psTool]);
    button.classList.toggle("active", button.dataset.psTool === sheet.tool);
    button.setAttribute("aria-pressed", String(button.dataset.psTool === sheet.tool));
  }
  const names = passageJournalNames(p);
  els.passageSheet.querySelector(".ps-status").textContent = refusedText(p) || sheet.notice || (names.length ? `In ${names.join(", ")}` : "Unfiled");
  placeReaderSheets();
}
function setSheetTool(tool) {
  const sheet = passageSheet;
  if (sheet?.mode !== "edit") return;
  const panel = els.passageSheet.querySelector(".ps-panel");
  sheet.handle?.commit?.();
  sheet.handle = null;
  sheet.tool = tool;
  panel.replaceChildren();
  panel.classList.toggle("hidden", !tool);
  if (tool === "highlight" || tool === "underline") sheet.handle = mountStyleTool(panel, sheet.id, [tool]);
  else if (tool === "tag") sheet.handle = mountTagTool(panel, sheet.id);
  else if (tool === "note") sheet.handle = mountNoteTool(panel, sheet.id, () => { if (passageSheet === sheet) setSheetTool(null); });
  else if (tool === "journals") sheet.handle = mountJournalsTool(panel, sheet.id);
  else if (tool === "file") {
    sheet.handle = mountFilingTool(panel, sheet.id, currentBook, () => {
      if (passageSheet !== sheet) return;
      const next = sheet.then;
      sheet.then = null;
      setSheetTool(next);
    });
  }
  updatePassageSheet();
  sheet.handle?.focus?.();
}
els.passageSheet.addEventListener("click", (e) => {
  const fresh = e.target.closest("[data-ps-new]"), tool = e.target.closest("[data-ps-tool]"), journal = e.target.closest("[data-ps-journal]");
  if (fresh) captureFromBar(fresh.dataset.psNew);
  else if (e.target.closest("[data-ps-continue]")) continuePassage();
  else if (journal && passageSheet?.id) viewInJournal(passageSheet.id, journal.dataset.psJournal);
  else if (e.target.closest("[data-ps-edit]") && passageSheet?.id) openPassageSheet(passageSheet.id);
  else if (tool) setSheetTool(passageSheet?.tool === tool.dataset.psTool ? null : tool.dataset.psTool);
  else if (e.target.closest("[data-ps-close]")) {
    // Cancel, on a passage not yet made: let go of the selection as well.
    const unmade = passageSheet?.mode === "new";
    closePassageSheet();
    if (unmade) dropSelection();
  }
  else if (e.target.closest("[data-ps-delete]") && passageSheet?.id) {
    if (!confirm("Delete this passage?\n\nIt is removed from every journal and from the book.")) return;
    const id = passageSheet.id;
    closePassageSheet();
    store.deletePassage(id);
  }
});

// ---- Passages tab ------------------------------------------------------
// Beside Chapters and Bookmarks. "This book" lists its passages in page order;
// "Journal" lists everything in the journals this book belongs to, across
// books, so a passage from an earlier volume is one tap away mid-read.
function setPassagesPolling(on) {
  if (on === passagesPolling) return;
  passagesPolling = on;
  if (on) store.startPolling(); else store.stopPolling();
}
function comparePassagesInBook(a, b) {
  try { return CFI.compare(a.source.cfi, b.source.cfi); }
  catch { return (Number(a.source?.percent) || 0) - (Number(b.source?.percent) || 0); }
}
// The journals this book belongs to: those that collect from it now, and any
// that still hold passages from when they did.
function panelJournalIds() {
  const ids = new Set(store.journalsCovering(currentBook).map((j) => j.id));
  for (const p of bookPassages()) for (const id of store.journalIdsOf(p)) ids.add(id);
  return [...ids];
}
function panelJournalPassages() {
  return [...new Map(panelJournalIds().flatMap((id) => store.passagesInJournal(id)).map((p) => [p.id, p])).values()];
}
function panelPassages() {
  if (passagesScope === "book") return bookPassages().sort(comparePassagesInBook);
  const key = store.bookKey(currentBook), query = els.passagesSearch.value, tag = els.passagesTag.value;
  return panelJournalPassages()
    .filter((p) => store.matchesQuery(p, query) && (!tag || store.hasTag(p, tag)))
    .sort((a, b) => {
      const ka = a.source?.book_key, kb = b.source?.book_key;
      if (ka === kb) return comparePassagesInBook(a, b);
      // The open book first, then the others by title.
      if (ka === key || kb === key) return ka === key ? -1 : 1;
      return String(a.source?.title || "").localeCompare(String(b.source?.title || ""), undefined, { sensitivity: "base" });
    });
}
function renderPassagesPanel() {
  if (!currentBook) return;
  const journalScope = passagesScope === "journal";
  els.passagesScopeBook.classList.toggle("active", !journalScope);
  els.passagesScopeJournal.classList.toggle("active", journalScope);
  els.passagesScopeBook.setAttribute("aria-pressed", String(!journalScope));
  els.passagesScopeJournal.setAttribute("aria-pressed", String(journalScope));
  els.passagesSearch.classList.toggle("hidden", !journalScope);
  els.passagesTag.classList.toggle("hidden", !journalScope);
  if (journalScope && document.activeElement !== els.passagesTag) {
    const tags = store.tagsOf(panelJournalPassages()), current = els.passagesTag.value;
    els.passagesTag.innerHTML = `<option value="">All tags</option>` + tags.map((t) => `<option value="${escapeHtml(t.tag)}">${escapeHtml(t.tag)} (${t.count})</option>`).join("");
    els.passagesTag.value = tags.some((t) => t.tag === current) ? current : "";
  }
  const key = store.bookKey(currentBook);
  const list = panelPassages();
  if (!list.length) {
    const message = !journalScope ? "No passages yet. Select some text on a page to highlight it."
      : !panelJournalIds().length ? "This book isn't in a journal yet."
      : "No passages match.";
    els.passagesList.innerHTML = `<div class="bookmarks-empty">${message}</div>`;
    return;
  }
  els.passagesList.innerHTML = list.map((p) => {
    const s = p.source || {};
    const meta = [store.passageAuthor(p), s.book_key !== key ? s.title : "", s.chapter, `${Math.round((Number(s.percent) || 0) * 100)}% through`, store.styleLabel(p.style), ...(p.tags || []).map((t) => `#${t}`)];
    return `<button class="toc-item passage-item" data-passage-id="${escapeHtml(p.id)}"><span class="passage-item-quote">${quoteHtml(p, 220)}</span>` +
      `${p.note ? `<span class="passage-item-note">${escapeHtml(p.note)}</span>` : ""}<span class="bookmark-item-meta">${meta.filter(Boolean).map(escapeHtml).join(" · ")}</span></button>`;
  }).join("");
}
function setPassagesScope(scope) {
  passagesScope = scope === "journal" ? "journal" : "book";
  renderPassagesPanel();
  els.passagesList.scrollTop = 0;
}
els.passagesScopeBook.addEventListener("click", () => setPassagesScope("book"));
els.passagesScopeJournal.addEventListener("click", () => setPassagesScope("journal"));
let passagesSearchTimer = null;
els.passagesSearch.addEventListener("input", () => {
  clearTimeout(passagesSearchTimer);
  passagesSearchTimer = setTimeout(renderPassagesPanel, 120);
});
els.passagesTag.addEventListener("change", renderPassagesPanel);
els.passagesList.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-passage-id]");
  const p = b && store.passage(b.dataset.passageId);
  if (!p || !readerView || !currentBook) return;
  // A visit either way: looking up a passage is not reading on from it, even
  // when it is in the book that is open.
  if (p.source?.book_key === store.bookKey(currentBook)) { closeTocView(); visitInOpenBook(p, false); }
  else visitPassage(p);
});

// ---- Visits ------------------------------------------------------------
// Journal to book. The book opens at the passage and nothing about the visit is
// saved: the reader's place in that book and whether it is finished are exactly
// as they were. "Go to my place" turns the visit into ordinary reading from the
// saved place; backing out returns to the journal, and to the page that was
// open if the journal was consulted from inside a book. That holds when the
// passage is in the very book being read: going to look at it must not become
// the reader's place.
function visitPassage(passage) {
  const book = store.findBook(passage, allBooks);
  if (!book) { alert("This book is no longer in the library, so the passage can't open its page."); return; }
  const viaJournal = journalOverReader();
  // The visit shows on top; the journal waits underneath for "Back to journal".
  if (viaJournal) lowerJournal();
  if (readerView && currentBook && store.bookKey(currentBook) === passage.source?.book_key) {
    visitInOpenBook(passage, viaJournal);
    return;
  }
  // A visit made from within a visit keeps the original way back.
  const fromBook = visit ? visit.fromBook : currentBook;
  openReader(book, { passage, fromBook: fromBook || null, viaJournal: viaJournal || !!visit?.viaJournal });
}
// A passage in the book that is already open. No book to switch to: the visit
// starts where the reader is, remembering the page to return to.
function visitInOpenBook(passage, viaJournal) {
  // Already visiting (this book from another, or another passage a moment
  // ago): the way back stays as it was.
  visit = visit
    ? { ...visit, passage, viaJournal: viaJournal || visit.viaJournal }
    : { passage, fromBook: null, viaJournal, returnCfi: currentLocation.cfi || progress.books[currentBook.id]?.cfi || null };
  updateVisitBar();
  readerView.goTo(passage.source.cfi);
}
function updateVisitBar() {
  updateReplacedBar();
  els.visitBar.classList.toggle("hidden", !visit);
  if (!visit) return;
  els.visitLabel.textContent = visit.returnCfi !== undefined ? "Visiting a passage"
    : `Visiting ${currentBook?.title || visit.passage.source?.title || "a passage"}`;
}
// Back to the journal as it was consulted: the journal view over the page, or
// the reader's own Passages tab.
function reopenJournal(viaJournal) {
  if (viaJournal) raiseJournal();
  else openTocView("passages");
}
function leaveReader() {
  if (!visit) { closeReader(); return; }
  const { fromBook, viaJournal } = visit;
  // Within the open book: back to the page that was being read.
  if (visit.returnCfi !== undefined) { goToMyPlace().then(() => reopenJournal(viaJournal)); return; }
  if (!fromBook) { closeReader(); return; }
  // Back to the book that was open.
  openReader(fromBook).then(() => {
    if (!viaJournal) passagesScope = "journal";
    reopenJournal(viaJournal);
  });
}
async function goToMyPlace() {
  if (!visit || !readerView || !currentBook) return;
  const saved = visit.returnCfi || progress.books[currentBook.id]?.cfi;
  // Hold saving until the reader has arrived, so the passage's page isn't
  // recorded as the place on the way there.
  readerReady = false;
  visit = null;
  updateVisitBar();
  try {
    if (saved) await readerView.goTo(saved);
    else await readerView.goToTextStart();
  } catch {}
  readerReady = true;
}
// Offline, a visit needs the book on this device. Its absence is not an error
// worth alarming anyone over, and the passage is still readable in the journal.
// Foliate says only that opening failed, so ask the server for the file again to
// find out which of the possible reasons it was.
async function showOpenProblem(book) {
  const opened = readerView;
  let message;
  try {
    const res = await fetch(`/api/book/${book.id}/file`);
    res.body?.cancel().catch(() => {});
    if (res.status === 401) { window.location.href = "/login"; return; }
    message = res.ok ? "This book's file is damaged and can't be opened."
      : res.status === 404 ? "This book's file is gone. It may have been moved, renamed or deleted."
      : "HonLib couldn't read this book's file.";
  } catch { message = "HonLib can't be reached, so this book can't be opened. Check your connection."; }
  // Closed, or another book opened, in the meantime.
  if (readerView !== opened || currentBook?.id !== book.id) return;
  els.readerLoading.innerHTML = `<div class="reader-problem"><p>${escapeHtml(message)}</p><div class="row"><button type="button" class="btn primary" data-again>Try again</button><button type="button" class="btn" data-back>Back to library</button></div></div>`;
  els.readerLoading.querySelector("[data-again]").addEventListener("click", () => openReader(book));
  els.readerLoading.querySelector("[data-back]").addEventListener("click", closeReader);
}
function showVisitUnavailable() {
  els.readerLoading.innerHTML = `<div class="visit-unavailable"><p>This book isn't on this device.</p><p>Did you sync the book to this device with Syncthing?</p><p class="visit-unavailable-note">The passage itself is still in your journal.</p><button type="button" class="btn">Back to journal</button></div>`;
  els.readerLoading.querySelector("button").addEventListener("click", leaveReader);
}
els.visitBack.addEventListener("click", leaveReader);
els.visitPlace.addEventListener("click", () => {
  const viaJournal = !!visit?.viaJournal;
  goToMyPlace().then(() => { if (viaJournal) dismissLoweredJournal(); });
});

// A journal or passage changed, here or on another device.
let clubReaderPolling = false;
function updateClubReaderPolling() {
  const on = !!(currentBook?.club_id || store.clubJournalForBook(currentBook));
  if (on === clubReaderPolling) return;
  clubReaderPolling = on;
  if (on) store.startPolling(); else store.stopPolling();
}
function onJournalChange() {
  renderSyncNotice();
  updateClubReaderPolling();
  if (bookActionsBook && clubBookOf(bookActionsBook) && !$("#book-club-panel [data-open-club-journal]")) {
    renderClubPanel(bookActionsBook);
  }
  syncMarks();
  updatePassageSheet();
  if (tocTab === "passages" && !els.tocView.classList.contains("hidden") && document.activeElement !== els.passagesSearch) renderPassagesPanel();
}
// Tapping the reader chrome (toolbar, edges) outside the popover dismisses it.
// Taps inside the book are handled by the per-document selection listener.
document.addEventListener("pointerdown", (e) => {
  if (!els.dictPopover.classList.contains("hidden") && !els.dictPopover.contains(e.target)) closeDictPopover();
  if (passageSheet && !els.passageSheet.contains(e.target)) closePassageSheet();
  // A selection goes when the sheet that was about it is put away.
  if (pendingSelection && !readerSheetOpen()) dropSelection();
  if (!els.readerFonts.classList.contains("hidden") && !els.readerFonts.contains(e.target) && !e.target.closest('[data-role="font-menu"]')) closeReaderFontMenu();
  if (!els.readerRefreshPanel.classList.contains("hidden") && !els.readerRefreshPanel.contains(e.target) && !e.target.closest("#reader-refresh")) closeReaderRefreshMenu();
});
els.readerClose.addEventListener("click", leaveReader);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshOpenReaderProgress(); });
window.addEventListener("online", () => flushPlaces().then(refreshOpenReaderProgress));
window.addEventListener("focus", refreshOpenReaderProgress);
els.tocToggle.addEventListener("click", openTocView);
els.readerCollapse.addEventListener("click", hideReaderChrome);
els.tocBack.addEventListener("click", closeTocView);
els.tocContentsTab.addEventListener("click", () => setTocTab("contents"));
els.tocBookmarksTab.addEventListener("click", () => setTocTab("bookmarks"));
els.tocPassagesTab.addEventListener("click", () => setTocTab("passages"));
els.tocList.addEventListener("click", (e) => { const b = e.target.closest("button[data-href]"); if (b && readerView) { readerView.goTo(b.dataset.href); closeTocView(); } });
els.bookmarksList.addEventListener("click", (e) => { const b = e.target.closest("button[data-cfi]"); if (b && readerView) { readerView.goTo(b.dataset.cfi); closeTocView(); } });
els.readerTheme.addEventListener("click", () => { readerSettings.theme = readerSettings.theme === "dark" ? "light" : "dark"; saveReaderSettings(); applyReaderTheme(); });
els.readerFullscreen.addEventListener("click", toggleFullscreen);
els.readerSpread.addEventListener("click", () => { readerSettings.spread = !spreadEnabled(); saveReaderSettings(); applyReaderTheme(); });
els.readerColumns.addEventListener("click", () => { readerSettings.columns = !columnsConstrained(); saveReaderSettings(); applyReaderTheme(); });
els.readerProgressToggle.addEventListener("click", () => {
  const on = !progressEnabled();
  readerSettings.progress = on;
  // Switching the readout off rewinds the detail cycle, so the next time it is
  // switched on it starts from the plain chapter bar again.
  if (!on) readerSettings.progressMode = 0;
  saveReaderSettings(); updateProgressButton(); updateProgressUI();
});
els.sizeToggle.addEventListener("click", (e) => {
  const fontButton = e.target.closest('button[data-role="font-menu"]');
  if (fontButton) return toggleReaderFontMenu();
  const b = e.target.closest("button[data-step]");
  if (b) stepFontScale(Number(b.dataset.step));
});
// Reader font picker: a small popup list above the control sheet. Each option
// previews itself in its own face; the current font is highlighted.
function renderReaderFontMenu() {
  els.readerFonts.innerHTML = FONTS.map((f) =>
    `<button type="button" class="reader-font-item${f.id === readerSettings.font ? " current" : ""}" data-font="${f.id}" style="font-family:${escapeHtml(f.stack)}">${escapeHtml(f.label)}</button>`
  ).join("");
}
function closeReaderFontMenu() { els.readerFonts.classList.add("hidden"); }
function toggleReaderFontMenu() {
  if (els.readerFonts.classList.contains("hidden")) { closeReaderRefreshMenu(); renderReaderFontMenu(); els.readerFonts.classList.remove("hidden"); }
  else closeReaderFontMenu();
}
function setReaderFont(id) {
  if (!FONT_BY_ID[id] || id === readerSettings.font) { closeReaderFontMenu(); return; }
  readerSettings.font = id;
  saveReaderSettings();
  if (els.libFont) els.libFont.value = readerSettings.font;
  closeReaderFontMenu();
  // Re-measure the new face's advance before re-laying out so the cpl-based
  // sizing stays right; applyReaderTheme falls back to a default until it lands.
  ensureFontAdvance(currentReaderFont()).then(applyReaderTheme);
  applyReaderTheme();
}
els.readerFonts.addEventListener("click", (e) => { const b = e.target.closest("button[data-font]"); if (b) setReaderFont(b.dataset.font); });
els.readerRefresh.addEventListener("click", toggleReaderRefreshMenu);
els.readerRefreshSlider.addEventListener("input", () => {
  readerSettings.refreshEvery = Math.max(0, Math.min(25, Math.round(Number(els.readerRefreshSlider.value) || 0)));
  pageTurnsSinceRefresh = 0;
  saveReaderSettings();
  updateRefreshButton();
  updateRefreshPanelUI();
});
if (!document.fullscreenEnabled) els.readerFullscreen.classList.add("hidden");
document.addEventListener("fullscreenchange", updateFullscreenButton);
updateFullscreenButton();
function scheduleReaderRelayout() {
  if (!readerView) return;
  clearTimeout(readerResizeTimer);
  // A soft keyboard resizes the window. Re-paginating the book behind a note
  // that is being typed would flash an e-ink screen on every keystroke's worth
  // of layout; wait until the field is left.
  if (typingInReader()) { relayoutHeld = true; return; }
  relayoutHeld = false;
  readerResizeTimer = setTimeout(applyReaderTheme, 120);
}
let relayoutHeld = false;
function typingInReader() {
  const active = document.activeElement;
  return !!active && els.reader.contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName);
}
els.reader.addEventListener("focusout", () => setTimeout(() => { if (relayoutHeld && !typingInReader()) scheduleReaderRelayout(); }, 0));
window.addEventListener("resize", scheduleReaderRelayout);
// The reader unhides from display:none, so the viewer often measures 0px on the
// first render — foliate then lays the text into a zero-width column and the
// page looks blank until something forces another render (which is why toggling
// the theme "fixes" it). Re-lay-out whenever the viewer's real size lands, which
// also covers orientation changes and e-ink relayouts.
if ("ResizeObserver" in window) {
  new ResizeObserver(scheduleReaderRelayout).observe(els.viewer);
}
// Foliate turns the page by itself when a selection runs past the end of the
// one showing, so that a drag can carry on. On a touchscreen nothing is being
// dragged: a long press on a word hyphenated across the page break is enough,
// and the page is gone from under the passage being marked. Page turns are the
// reader's to make, so the renderer's own are let through only from here. A
// passage that does run on is continued by asking (see continuePassage).
function ownPageTurns(renderer) {
  for (const dir of ["next", "prev"]) {
    const turn = renderer[dir].bind(renderer);
    renderer[dir] = (...args) => (turningPage ? turn(...args) : Promise.resolve());
  }
}
function turnPage(go) {
  if (catchingUp) return;
  // On its way somewhere: not to be pulled back (see keepThePage).
  settledStart = null;
  turningPage = true;
  try { return go(); } finally { turningPage = false; }
}
// Turning the page lets go of whatever was selected on it, sheet and all. A
// passage being carried forward is the exception: it keeps its sheet through
// the turn.
function readerNext() { if (readerView) { if (!carrying) closeReaderSheets(); turnPage(() => readerView.goRight()); } }
function readerPrev() { if (readerView) { if (!carrying) closeReaderSheets(); turnPage(() => readerView.goLeft()); } }
// Hook a native wrapper (e.g. an Android WebView that captures the BOOX volume
// buttons) can call: window.ebookTurnPage('next' | 'prev').
window.ebookTurnPage = (dir) => { if (readerView && !journalOverReader()) (dir === "prev" ? readerPrev() : readerNext()); };

// Page-turn keys. We accept the usual e-reader keys (arrows, PageUp/Down, space)
// plus the volume keycodes — so whatever a BOOX button remap or wrapper emits,
// the reader turns the page. (Chrome itself does NOT deliver volume keys to a
// web page; those branches only fire if something forwards a real key event.)
function handleReaderKey(e) {
  // With the journal over the page, keys are the journal's.
  if (!readerView || journalOverReader()) return;
  const tocOpen = !els.tocView.classList.contains("hidden");
  if (e.key === "Escape") {
    e.preventDefault();
    if (readerSheetOpen()) return closeReaderSheets();
    return tocOpen ? closeTocView() : leaveReader();
  }
  // Keys typed into a note, a tag or a search box are text, not page turns.
  if (e.target?.closest?.("input, textarea, select")) return;
  if (tocOpen) return; // don't page through the book while the contents view is up
  const k = e.key, code = e.keyCode || e.which;
  if (k === "ArrowRight" || k === "PageDown" || k === " " || k === "Spacebar" || k === "AudioVolumeDown" || code === 25) { e.preventDefault(); return readerNext(); }
  if (k === "ArrowLeft" || k === "PageUp" || k === "AudioVolumeUp" || code === 24) { e.preventDefault(); return readerPrev(); }
}
document.addEventListener("keydown", handleReaderKey);

function setTheme(mode) { if (mode === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", mode); localStorage.setItem("ebook-library.theme", mode); document.querySelectorAll("[data-theme-set]").forEach((b) => b.classList.toggle("active", b.dataset.themeSet === mode)); }
document.querySelectorAll("[data-theme-set]").forEach((b) => b.addEventListener("click", () => setTheme(b.dataset.themeSet)));

// ---- Library drawer: search, sort, filter, layout, theme ----
function openDrawer() { els.drawer.classList.remove("hidden"); updateLibControls(); }
function closeDrawer() { els.drawer.classList.add("hidden"); }
els.openMenu.addEventListener("click", openDrawer);
els.drawer.addEventListener("click", (e) => { if (e.target.hasAttribute("data-close-drawer")) closeDrawer(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !els.drawer.classList.contains("hidden")) closeDrawer(); });
let libSearchTimer = null;
els.libSearch.addEventListener("input", () => {
  libSearch = els.libSearch.value;
  clearTimeout(libSearchTimer);
  libSearchTimer = setTimeout(renderSections, 120);
});
els.viewToggle.addEventListener("click", (e) => {
  const b = e.target.closest("[data-view]"); if (!b) return;
  libView.view = b.dataset.view;
  saveLibView(); updateLibControls(); renderSections();
});
els.shelvesToggle.addEventListener("click", (e) => {
  const b = e.target.closest("[data-shelves]"); if (!b) return;
  if (b.dataset.shelves === libView.shelves) return;
  libView.shelves = b.dataset.shelves;
  // Changing the layout starts over with every shelf closed.
  openShelves.clear(); saveOpenShelves();
  saveLibView(); updateLibControls(); renderSections();
});
els.sortToggle.addEventListener("click", (e) => {
  const b = e.target.closest("[data-sort]"); if (!b) return;
  // Re-clicking the active sort flips direction. Dates start with newest;
  // alphabetical sorts start at A→Z.
  if (b.dataset.sort === libView.sort && libView.sort !== "series") libView.dir = libView.dir === "desc" ? "asc" : "desc";
  else { libView.sort = b.dataset.sort; libView.dir = b.dataset.sort === "added" ? "desc" : "asc"; }
  saveLibView(); updateLibControls(); renderSections();
});
els.sortDir.addEventListener("click", () => {
  if (libView.sort === "series") return;
  libView.dir = libView.dir === "desc" ? "asc" : "desc"; saveLibView(); updateLibControls(); renderSections();
});
els.libFont.addEventListener("change", () => setReaderFont(els.libFont.value));
els.filterAuthor.addEventListener("change", () => { libFilter.author = els.filterAuthor.value; renderSections(); });
els.filterSeries.addEventListener("change", () => { libFilter.series = els.filterSeries.value; renderSections(); });
els.clearFilters.addEventListener("click", clearSearchAndFilters);
els.resultsClear.addEventListener("click", clearSearchAndFilters);

els.refreshLibrary.addEventListener("click", async () => {
  els.refreshLibrary.disabled = true;
  try {
    await loadProgress();
    // Club first: it shelves books the other reader shared, and its state is
    // what badges them.
    await loadClub();
    const res = await api("/api/library/refresh", { method: "POST" });
    setLibraryData(res);
    renderSections();
  } catch (e) {
    showLibraryError("Couldn't refresh library", e);
  } finally {
    els.refreshLibrary.disabled = false;
  }
});

// True only when the optional IRC acquisition plugin is installed. When false,
// the "Add" tab (IRC search) is hidden but the Staging tab — for editing
// metadata on files dropped into the staging folder manually — stays usable.
let HAS_IRC = false;
let HAS_SHARED = false; // several copies on this server, see shared.py
async function loadIrcStatus() {
  try {
    const features = await api("/api/features");
    HAS_IRC = !!features.irc;
    HAS_SHARED = !!features.shared;
    els.segShared.classList.toggle("hidden", !HAS_SHARED);
    // Inside the Android app the sign-in belongs to the app's own settings.
    const inShell = !document.querySelector("#app-settings").classList.contains("hidden");
    document.querySelector("#account-actions").classList.toggle("hidden", !features.signed_in || inShell);
    document.querySelector("#change-password").classList.toggle("hidden", !features.can_change_password);
    $("#irc-way").classList.toggle("hidden", !HAS_IRC);
    cantWrite = features.cant_write || [];
    renderSyncNotice();
  } catch {}
  if (!HAS_IRC) return;
  try {
    const s = await api("/api/irc/status");
    els.addIcon.innerHTML = s.connected ? `<path d="M12 5v14M5 12h14" />` : `<path d="M12 8v5M12 17h.01" /><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z" />`;
    els.openDownload.title = s.connected ? "Add books" : "Add books — IRC offline";
  } catch {
    els.addIcon.innerHTML = `<path d="M12 8v5M12 17h.01" /><path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z" />`;
    els.openDownload.title = "Add books — IRC status unknown";
  }
}
// ---- What hasn't been loaded or saved ---------------------------------------
// One line at the top of the library for everything that went wrong between
// this device and the server, so that a book that looks unread, or a journal
// that isn't there, is never left unexplained.
const RECOVERY_SEEN_KEY = "ebook-library.recoverySeen";
// Folders the server can't save to, as it put it.
let cantWrite = [];
function joinWords(list) { return list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`; }
function renderSyncNotice() {
  const journal = store.syncState();
  const lines = [...cantWrite];
  const missing = [libraryFailed && "library", progressFailed && "reading places", journal.failed && "journals"].filter(Boolean);
  if (missing.length) lines.push(`Couldn't load your ${joinWords(missing)}. What you see is what this device last knew.`);
  const waiting = [];
  if (unsavedPlaces.size) waiting.push(`${unsavedPlaces.size} reading place${unsavedPlaces.size === 1 ? "" : "s"}`);
  if ((journal.failed || journal.unsent) && journal.waiting) waiting.push(`${journal.waiting} journal change${journal.waiting === 1 ? "" : "s"}`);
  if (waiting.length) lines.push(`Waiting to be sent: ${joinWords(waiting)}.`);
  if (journal.refused) lines.push(`${journal.refused} journal change${journal.refused === 1 ? "" : "s"} couldn't be saved on the server and ${journal.refused === 1 ? "is" : "are"} kept on this device only.`);
  els.syncNotice.classList.toggle("hidden", !lines.length);
  if (els.syncNoticeMessage.textContent !== lines.join(" ")) els.syncNoticeMessage.textContent = lines.join(" ");

  let seen = "";
  try { seen = localStorage.getItem(RECOVERY_SEEN_KEY) || ""; } catch {}
  const recovered = progress.recovered;
  els.recoveryNotice.classList.toggle("hidden", !recovered || recovered.at === seen);
  if (!recovered) return;
  const from = recovered.restored_from ? new Date(recovered.restored_from).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
  els.recoveryNoticeMessage.textContent = from
    ? `The file with your reading places was damaged. HonLib went back to the copy from ${from} and kept the damaged file.`
    : "The file with your reading places was damaged and there was no earlier copy to go back to. HonLib kept the damaged file.";
}
els.recoveryNoticeDismiss.addEventListener("click", () => {
  try { localStorage.setItem(RECOVERY_SEEN_KEY, progress.recovered?.at || ""); } catch {}
  els.recoveryNotice.classList.add("hidden");
});
els.syncNoticeRetry.addEventListener("click", async () => {
  els.syncNoticeRetry.disabled = true;
  try {
    await store.retry(); await loadLibrary();
    try { cantWrite = (await api("/api/features")).cant_write || []; } catch {}
    renderSyncNotice();
  } finally { els.syncNoticeRetry.disabled = false; }
});
// Something is waiting to go out: keep trying while the app is open, whether or
// not the browser ever says it is back online.
setInterval(() => { if (!document.hidden && unsavedPlaces.size) flushPlaces(); }, 15000);

// ---- E-reader ---------------------------------------------------------------
// What to type on an e-reader running CrossPoint to download books from here
// and sync places with it.
const eReader = { modal: $("#e-reader-modal"), title: $("#e-reader-title"), body: $("#e-reader-body") };
function eReaderHtml(info) {
  if (!info.on) return `<p>An e-reader running CrossPoint can download books from this library and sync your place.</p>
    <p>It's off. To turn it on, whoever runs this server sets <code>EBOOK_LIB_CROSSPOINT_SYNC_USERNAME</code> and <code>EBOOK_LIB_CROSSPOINT_SYNC_PASSWORD</code>, then restarts HonLib.</p>`;
  // Inside the Android app this page comes from the device itself, so only the
  // server knows the address an e-reader can reach.
  const local = /^(localhost|127\.|\[::1\])/.test(location.host);
  const address = local ? info.address : location.origin;
  const field = (label, value) => `<div class="e-reader-field"><div><span>${label}</span><code>${escapeHtml(value)}</code></div><button type="button" class="btn" data-copy="${escapeHtml(value)}" aria-label="Copy ${label}">Copy</button></div>`;
  return `<p>On an e-reader running CrossPoint, enter these under Settings → Connectivity: the first in OPDS Servers, the second in CrossPoint Sync.</p>
    ${field("OPDS Server URL", `${address}/opds`)}${field("Sync Server URL", address)}${field("Username", info.username)}
    <p>Both use the e-reader password, which isn't your HonLib password. Whoever runs this server has it. For sync, set Server Type to KoSync.</p>
    <p>Then open File Transfer → OPDS Browser to download books.</p>`;
}
document.querySelector("#open-e-reader").addEventListener("click", async () => {
  closeDrawer();
  eReader.body.innerHTML = "<p>Loading…</p>";
  openModal(eReader.modal, eReader.title);
  try { eReader.body.innerHTML = eReaderHtml(await api("/api/e-reader")); }
  catch { eReader.body.innerHTML = "<p>Couldn't reach the server. Try again when you're connected.</p>"; }
});
eReader.modal.addEventListener("click", async (e) => {
  if (e.target === eReader.modal || e.target.hasAttribute("data-close-e-reader")) return closeModal(eReader.modal);
  if (!e.target.dataset.copy) return;
  const button = e.target;
  button.textContent = await copyText(button.dataset.copy) ? "Copied" : "Couldn't copy";
  setTimeout(() => { button.textContent = "Copy"; }, 1200);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(eReader.modal); });

document.querySelector("#sign-out").addEventListener("click", async () => {
  const waiting = unsavedPlaces.size + store.pendingCount() + store.syncState().refused;
  if (waiting && !confirm("Some changes on this device haven't been saved on the server yet. They stay on this device, and HonLib sends them after you sign in again. Everything else is removed from it. Sign out?")) return;
  try {
    const res = await fetch("/logout", { method: "POST" });
    if (!res.ok) throw new Error(`error ${res.status}`);
    window.location.href = "/login";
  } catch (e) { alert("Couldn't sign out: " + e.message); }
});

// ---- Update notice -------------------------------------------------------
// Compare the build stamped into the bundle we were served with the one the
// server is offering. Current Android shells expose an explicit apply action
// that downloads (if necessary), activates, restarts the local proxy, and
// reloads. Older shells retain the cold-start instructions and never see a
// control they cannot handle.
//
// build-id.json exists only inside a built bundle; in a browser this 404s and
// the notice never appears, which is right — a reload there is already enough.
const UPDATE_DISMISSED_KEY = "ebook-library.updateDismissed";

function resetAppUpdateApply() {
  if (!els.appUpdateApply) return;
  els.appUpdateApply.disabled = false;
  els.appUpdateApply.textContent = "Apply update";
}

function configureAppUpdateAction() {
  const direct = typeof window.__readerShellApplyUpdate === "function";
  if (els.appUpdateMessage) {
    els.appUpdateMessage.textContent = direct
      ? "An update is available."
      : "An update is available. Fully close HonLib from Android's recent apps, then reopen it.";
  }
  els.appUpdateApply?.classList.toggle("hidden", !direct);
  resetAppUpdateApply();
}

window.addEventListener("hon-reader-shell-ready", configureAppUpdateAction);
window.addEventListener("hon-reader-update-failed", resetAppUpdateApply);
if (els.appUpdateApply) {
  els.appUpdateApply.onclick = () => {
    const apply = window.__readerShellApplyUpdate;
    if (typeof apply !== "function") return;
    els.appUpdateApply.disabled = true;
    els.appUpdateApply.textContent = "Applying…";
    try { apply(); } catch { resetAppUpdateApply(); }
  };
}

async function checkForAppUpdate() {
  let running, offered;
  try {
    const stamp = await fetch("/build-id.json", { cache: "no-store" });
    if (!stamp.ok) return;
    running = (await stamp.json()).buildId;
    const manifest = await fetch("/api/app-bundle/manifest", { cache: "no-store" });
    if (!manifest.ok) return;
    offered = (await manifest.json()).buildId;
  } catch { return; }
  if (!running || !offered || running === offered) return;
  // Dismissal is per-build, so declining one update never suppresses the next.
  if (localStorage.getItem(UPDATE_DISMISSED_KEY) === offered) return;
  configureAppUpdateAction();
  els.appUpdate?.classList.remove("hidden");
  if (els.appUpdateDismiss) {
    els.appUpdateDismiss.onclick = () => {
      try { localStorage.setItem(UPDATE_DISMISSED_KEY, offered); } catch {}
      els.appUpdate.classList.add("hidden");
    };
  }
}

setTheme(localStorage.getItem("ebook-library.theme") || "system");
populateFontSelect();
updateLibControls();
applyReaderTheme();
loadIrcStatus().then(loadStaging);
loadLibrary();
initJournals({ books: () => allBooks, visit: visitPassage, isHome: libIsHome, layout: () => libView.view, shelvesOf });
store.subscribe(onJournalChange);
checkForAppUpdate();

// Register the service worker so the app is installable as a PWA.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}
