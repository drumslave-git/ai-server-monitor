# Flight Deck UI kit

The look of AI Server Monitor: an instrument console for one server. Square, flat, dense, lowercase mono
labels, one lime that means "fine". Every screen is built from the components in `index.tsx`.

## The rule

A page never defines its own colours, type, borders or component styles, and writes no `className` and
no `style`. If a part is missing, add it to the kit first (a component in `index.tsx`, its rules in
`kit.css`, a token in `tokens.css` if it is a new value), then use it. Where a block sits in its parent
is said with the placement props the kit's blocks take: `flex`, `width`, `span`, `toEnd`.

Both of these must print nothing:

    grep -rn "className=" frontend/src --include=*.tsx | grep -v src/kit/
    grep -rn "CSSProperties\|style=" frontend/src --include=*.tsx | grep -v src/kit/

## Files

- `tokens.css`: every colour (dark by default, light when the system asks for light), the three typefaces
  and their text styles, spacing steps and sizes.
- `kit.css`: the rules of every component, written against the tokens only.
- `index.tsx`: the components. Each has a doc comment saying what it is for and what it takes.

The design kit with live previews of every component: https://claude.ai/artifact/CHS5xnv6x2P4zWmhEg6pFH

## Building a screen

- `Shell` > `Rail` + `Main` (done once, in `App.tsx`; `Rail` takes `meters`, shown above the automation box
  beside the page and as a row of the top bar on a phone, where the automation box, its state and its button, stands
  beside the brand; on a phone its pages are the `BottomBar`, fixed
  at the foot, the current one marked with `aria-current` and its own look; the ten words do not fit 320 or 390 px,
  so it scrolls sideways and opens with the current page in view, brought in at the nearer side; a tab tapped while in view leaves the strip where it is, so it keeps its place under the finger: four whole items show (three in a window of 360px or less) and the strip comes to rest on an item's edge (scroll snapping), so a label is never cut or crowded against the window's edge; beside the page, in a window too short for the list, the list scrolls inside the rail and fades into the rail's background over its top or foot where there is more (24 px, drawn above the items), and keeps the current page in view 28 px (`scroll-padding-block`) from the edge, so the next page peeks out under the fade; beside the page in a window shorter than 900 px (a laptop's 1280x800 included) the brand's two lines under the mark go, the app's name and its version with live or reconnecting, as in the phone's top bar, so every page of the rail stands in it: a choice, the mark's lamp still says live or reconnecting (its hint), and the version is then out of view (`@media (min-width: 761px) and (max-height: 899px)`); in a window shorter than 600 px the list, the gauges and the automation box scroll together in the rail instead, under the brand, which stays whole at the rail's top, with the same fade under the brand and at the rail's foot, and the current page is kept in view under the brand). `Main` `resetOn` scrolls back
  to the top when the value changes (the route). A page starts with `PageHeader`, then `Panel`s or `Panes`; its title is
  the page's one first-level heading (a `Hero` headline, the Dashboard's, is a second-level one). `subject` is read out
  after the title but not shown: a form's title is one word ("Edit", to fit a phone, the way back naming the thing), and a
  screen reader's list of headings says "Edit Example daily".
- The shell fills the window and the page scrolls inside `Main`, never the window. A page with a list
  beside its content uses `Panes` > `Pane side` (the list, `--pane-side` wide; `side="wide"`, `--pane-side-wide`, for rows that carry more) + `Pane`: each scrolls on
  its own, each as tall as its content up to the window's height, so a short list or a one-line note is no tall empty
  frame beside a long one, nor alone in main; a thread (`Pane thread`) runs to the window's foot, its composer there, and a
  bare pane keeps its save bar there. The parts of a pane's body never shrink to its height: the body scrolls, never a table on its own inside it. `Pane` takes `label`, `bare` (no panel frame: the groups of a Settings section stand in it as panels of their own, under
  each other, each as wide as the pane; a panel whose body is a list of cards, `Cards`, is marked `fd-panel-cards` by
  `Panel` itself), `foot` (stays at the pane's foot: a composer, a save bar), `resetOn` (back to the top when it changes; a thread to its end), `thread` (a conversation: it follows its end. It opens
  there and stays there while what it holds grows (a streamed chunk, a fold opened, the head turning compact); scrolled up
  by the owner (the wheel or the touchpad, a finger, its scrollbar held, the keys that scroll up from the thread's pane, not
  from a dialog in it, or with nothing focused) it stays where the owner put it, and back at its end (2 px or less from it) it follows again; so it
  does when the next answer starts (`thread.live` turns true: a question sent, a run that resumes), wherever the owner had
  scrolled. The browser moving it on its own (up to an end that was shorter for a moment) does not count; no scroll snap,
  no scroll anchoring in it. `thread.live`, an answer streaming in: scrolled up then, "jump to latest" (a button with
  the `latest` icon and its word) stands at the end of a row of its own at the top of the foot, so the thread's view ends
  above it and it covers no line (a thread with no foot: the row alone at the pane's foot, only while it shows), and takes the
  owner to the end, following again, and the focus to the composer (the foot's text box, else its first field that takes
  typing, never a file, a hidden input, a box to tick or an input that is a button; not after a finger's or a pen's tap, which would open the phone's
  keyboard over the end: told by the pointer that went down on it, forgotten when a key presses it). On a phone the page follows)
  and `onSubmit` (the pane is a `<form>`). On a phone the panes stack and the window scrolls; a `foot`
  sticks above the bottom bar.
- `PageHeader` sticks to the top of its scroller and turns compact while the page scrolls (the title keeps its
  size; the note and meta go and the padding tightens; fields keep their rows and wrap inside the head) (a scroll-driven animation; where the browser has none it simply stays full size). A page that would scroll less
  than the shrink (`--head-shrink`) once its head is compact keeps the head full: compacting would take back the room the
  page scrolls in, and the page would rock at its end. `PageHeader` settles it on each scroll of the page's scroller.
  `still` (Chat) holds the head full till its page first scrolls: the compaction runs at a scroll before its scroll event,
  so a head that started compactable turned compact for a frame on the first scroll of a page with little to scroll (a
  chat thread taken to its end as it opened grew 10px for that frame, and lost its end).
  Scrolled past the shrink, the head is held compact by a class (`fd-head-done`), the compaction not running: running at a
  scroller's end that ends on a fraction of a pixel over a half (a chat thread 532.42px tall), it had the browser set the
  scroll back every frame, a scroll event each, and a tooltip on the thread closed as it opened.
  The head's first line is the same on every page: the way back (`back`, its arrow and its word before the title at its
  baseline, at every width; its word names where it leads, a list's name or the page a page belongs to, "← jobs",
  "← Example daily" over a run or a summary's form, and the title says what this page is, "Edit", so a name is never in
  both: "Edit Example daily" beside "← Example daily" was cut to "EDIT EXAM…" on a phone, "Edit summary" by 15px), the
  title and the buttons, which stand at the title's top at the right edge of main, over the content, which fills main at
  every width: the same place on every page (every Settings section puts discard and save there, in that order). Where the buttons do not fit beside the title they take a row of their own under it, at the
  right. The title shows whole at every width: it takes the room the way back and the buttons leave and wraps there between
  its words, its lines balanced, so the buttons stand beside it; it is never narrower than its longest word, so the buttons
  take a row of their own before a word would break (a title cut at its end on one line read "BATTERY LOW AND DI…" on a
  phone). The title, the `meta` and the `note` run the whole line (no measure: a long title or note on a wide window stays one line instead of wrapping beside an empty row);
  in a main part narrower than L (1024px: a phone, a tablet, a window up to 1291px beside the rail; the head asks the
  room main has, not the window) the title is 2.5rem; on a phone it is 1.125rem, so a rule's or a check's name keeps its
  first words ("Battery below half") beside the way back, its save and "more actions" (a choice: at 1.5rem the title had
  165px there for the 215px those words take, once save stood beside it); there (a tablet) a `Button` or `LinkButton` of the head with an
  icon that is not the page's main action (`primary`) shows its icon alone,
  its word staying its name and its hint, as an `IconButton`'s, while the main action keeps icon and word. On a phone (760px
  and less) the main action (save, new run, run) is its icon alone beside the title, one tap, and never in a menu: while
  it works (`busy`, a save while it saves) its icon blinks as the spinner does (still under reduced
  motion), its word ("saving…") staying its name and hint. Two or more of the head's other buttons are a menu behind one
  "more actions" button (an `IconButton`, Carbon's overflow menu) beside the main action: a popover under it, each button
  there with its icon and word (an icon button with its name), one under the other across the menu, a long name ("Run
  Disk usage alone, without Example daily") wrapping inside its item, the menu keeping the page's edge (its padding) at
  both sides; while it is open the main action stays where it stood (a browser without anchor positioning shows it in
  the menu then); choosing one, Escape or a tap outside shuts it, and a dialog a button opens shuts it too. One other
  button stands beside the title as it is (as wide as "more actions" would be), and what is not a button (a `Status`,
  Settings' "unsaved changes") stays in the head's row, so the head reads on every page alike. A `Notice` keeps its
  action right after its text.
  `status` is what the page's last action said, an error or "saved": it stands on the title's line at its end, beside
  the buttons that made it (left of save), where the whole title leaves it room, else under the line at its end (on a
  phone at its start, under the title); never in the menu, and never cutting the title, so a long error reads whole next
  to the buttons that made it (a rule's or a check's save, a summary's run) and the head grows only where the line has
  no room for it.
  `tools` is a row under the title on every page that stays with it (filters); `fold` names it, and on a phone (760px and
  less) it folds behind an icon of that name, from a tablet up it is the row under the title as on a desktop; in a short
  window (480px tall or less, a phone on its side) it folds as on a phone, as the head stays in view only where it is
  lower than main; opened there, they stay where they are and the page scrolls past them (the head sticks again
  once they are shut), so they never cover half of a phone. In that row (a `Toolbar` of fields) the search field is as
  wide as `--measure-control` (narrower where the row is, down to its placeholder) and a select as wide as its longest
  option, so the filters stand together at the start of the row. The search field asks the row for 12rem only and grows
  from there, so it gives up its room before a select goes to the next row (the fields share a row, the buttons follow).
  Its buttons are one group in the order the page gives them, at every width: beside the title where all of them fit, else
  together on a row of their own at the right, never one beside the title and the rest under it.
- Layout: `Split` (blocks side by side that wrap; `stretch`), `Column` (blocks under each other),
  `Inline` (small things on one wrapping line: `gap`, `align` (`stretch`: the things of a line as tall as the tallest, a `CodeEditor` in a `Field` among them growing to its foot, so an MCP call's arguments end level with the input schema of its tool beside them), `between`, `nowrap`), `FieldPair` (two fields read together, an MCP call's arguments and its tool's input schema: side by side where its own width gives each a control's measure (52.5rem, a container query on the pair), their labels on one line, their controls on one row as tall as the first (the second's editor scrolls inside it), their errors and help on rows under them (an error directly under its control), so an error under one leaves both boxes one height; narrower, one under the other, each as tall as its text; at 3440 the pair is as tall as the arguments, not a block beside a long schema), `FormGrid` (fields
  in the field grid), `FormGroups` with `FormGroup` (`title`, `notes`: what the group is and how to fill it, sans under the title, before the fields, `actions`: buttons in a row under the fields, `result`: what they said, TestLines under the row, read out; `log`: what a test did, after the result and not read out; `panel`: the group is a panel of its own, its title on the band, for the groups of a form that stands on the page in a `Pane bare`, without `FormGroups`; without it the group is a section of the panel it stands in (an entry's card), its title over a hairline, never a frame in a frame: a form in named groups, each a title over its fields in the field grid, the groups flowing in columns of 40rem at least as a flow pane's panels do; `FormWide` puts a field on a row of its own; `FormCols` lays fields out in the field grid of a group without a title of its own, where one would repeat the panel's, such as the name and slug over a check's script), `ListPicker` (a list that is one choice, such as the sections of Settings: below L of main one select that names the current item instead of the list, above the form, which gets the width; the title of the `SectionHead` beside it (`Cols title`) is then left to a screen reader, the select saying the same, and its note stays), `Toolbar` (the filter bar above a list, one pattern on every page: the search field first, then the selects, then the filters that are on and the buttons; in a page head a select is as wide as its longest option and the search field takes the room left, so a page gives its fields no widths of its own; selects that belong together stand in an `Inline` in the bar and take the next row together where they do not fit beside the search field, never one of them alone on a row (the calls list's purpose, status and range at 768 and 1024), and on a phone they fill their rows as the bar's own fields do), `Actions` (buttons side by side; `fill`: the decisions of a card in tracks of one width, a link keeping its own: a track is `--fill-button` (the longest decision) and its share of the spare room, the tracks a card has room for stay, empty ones too (`auto-fill`), so as many stand on a line as fit whatever their words, every button is as wide as the others, three buttons in a wide card are not three thirds of it, one a line across a phone's card, and every card's decisions break alike), `Scroll` (a height
  limit; `endOn` keeps it at its end as a conversation grows), `SectionHead` (a section's title, its note beside it on the title's line where 20rem are left for it, else under it, and its buttons), `Labeled` (a small heading over what it
  names). `gap` is a step of the spacing scale (1 = 4px … 6 = 24px). `Split`, `Column` and `Row` given
  `onSubmit` are a `<form>`.
- Inside a `Panel`: ruled lines (`Row`, `Table`, `Fold`, `List`, `Empty`, `TestLine`: `ok`, or `running` with `step`, the step a test is on, beside its words or on a line under them where it does not fit; its ok or failed is as wide as "failed" whatever it says and stands on the words' first line, so the words of lines one under another start at one x) and
  padded parts (`Pad`; `pad` on the panel when the whole body is one), in any order. All of them start their text at one
  inset, `--space-5`, the inset of the panel's head: a list item, a row, a table's first and last cell, a padded part, a card's
  head and form. Two tables of one panel stand apart by the panel gap under a rule across the panel, so the second's column
  names (or, stacked, its first row) never read as one more row of the first.
  `Row` takes
  `column`, `sticky` (the composer of a thread) and `current`. A `Fold` directly in a panel has the panel's
  gutter on its head and body; a `Fold` inside a `Pad` has none (the Pad's is enough), so put no `Pad` in a
  Fold's body; a `Row` in an open Fold's body starts where the fold's other lines start (the body has the inset, the row adds none). A `Fold` in the body of another takes `nested` (indented under the title of the outer one, its own body one step
  further). A Fold's head is one line where it has the room: a long title is cut with an ellipsis, the `meta` is never cut, it breaks between its parts (give it `Parts`); `peek` is a quote of what the fold holds (the start of a message), shown after the meta while the fold is closed, cut where its line ends. In a fold under 40rem the meta and the peek take lines of their own under the title, starting where the tag starts, so the folds of a list keep one form; `keepMeta` keeps a short meta ("3 attempts") on the title's line at any width: the title gives way instead; `wrap` is for a title that is the row's main text (a scenario's name): it wraps onto more lines instead of being cut, and grows no wider than its words, so the meta stands right after it as in any fold (at 3440 a scenario's level stood 1500px from its name). A panel head whose `aside` is icon buttons inside `Actions` keeps them on the title line: the `meta` gives way (wraps).
- Scripts and numbers (`editor.tsx`, `metrics.tsx`, imported from `kit/editor` and `kit/metrics`, not from the kit's index, so CodeMirror and recharts load only with the pages that show them): `CodeEditor` (a CodeMirror 6 editor: line numbers, the language read from the shebang line by `scriptLanguage`, python and shell highlighted, anything else plain; `lang` names the language of a text with no shebang line (`shell` for a one-line command, `json` for an MCP call's arguments); `label` is its accessible name, `invalid` gives it the error colour's border and `aria-invalid`, as an `Input`'s (an MCP call's arguments that are no JSON object), `readOnly` shows a script that cannot be changed, `minHeight` and `maxHeight` are CSS lengths; a script's editor has no `maxHeight`: it is as tall as the script, so the whole script is in sight and its pane scrolls, never a box inside the pane; `fill`: the script being written (a check's) also takes the height its column leaves in Cols side by side, so a short script beside Write with AI is no strip over a bare column, a longer one makes its column scroll; stacked it is as tall as the script; it is coloured by the tokens, so dark and light need no second theme; the bracket that matches the one at the cursor is tinted only while the editor has the focus, as a highlight of where the cursor is, never a mark left on an editor nobody is in), `DiffView` (two versions of a script side by side with the changes marked, the old one at the left; in a box narrower than two whole lines of code (twice `--measure-prose`, 92rem) one column instead: the new script with each removed part over the lines that replaced it, long lines wrapped; read-only; `labels` name the two sides, the second one names the one column), `MetricChart` (one number of a check over time: a time axis, the warn and crit limits as dashed lines in their tones, the scale from `min` to `max` when given, the unit in the title and on the scale; the key under it is HTML) and `metricText` (a value with its unit: `91%`, `0.35 s`). Charts need a place of known size: they stand in an `Overview fill`, each in a `Pad`, so they keep the panel's inset, stand side by side where they fit and share their row whatever their count (one chart takes the whole panel, two half of it each: the numbers of a check, the hardware charts of a benchmark). A plot is a quarter as tall as it is wide, from 11rem to 20rem, so a chart across a wide panel is no strip. Every part of a chart is in the tokens' colours: its numbers in the text colour (recharts writes a tick's colour into its inline style, so the ticks are given `currentColor` and the chart the text colour; a stylesheet alone leaves them recharts' grey), the grid in the line colour, the limits in their tones; the scale's column is as wide as its longest number (`width="auto"`), so a number is never cut.
- Controls: `Button` (`primary`, `warn` for what changes the server, `danger` for what deletes,
  `link`; `icon` puts an icon before the word; `cut`: the word may end in an ellipsis where its line is shorter, for a long name as a link; `busy`: at work, a save while it saves: `aria-busy` and `aria-disabled`, never `disabled`, so it keeps the focus and is read out as busy, a press does nothing (a submit sends nothing), it looks off and its icon blinks; its word says so ("saving…"). A form's save is `disabled` only while there is nothing to save, `busy` while it saves: Settings, a check, a summary, a rule, a note), `LinkButton` (also `icon`), `IconButton` (an icon alone:
  `label` is its accessible name and its hint, `hint` a longer one (not shown while what the button opened is open,
  `aria-expanded="true"`: the filters under the filter button; it stands over the button, under it where there is no room,
  and near the window edge it is shifted inside the window a small gap off the edge, never touching it), `count` a number beside the icon,
  `small` for repeated actions in rows, `variant`, `type`), `IconLink` (the same as a link: it goes
  somewhere or downloads a file), `Switch`, `Checkbox` (`some` = partly selected; `CheckboxBlank` keeps its
  room; `subject`: what the box is about, read out after its label but not shown, so rows that show the same label each
  have a name of their own; in `Parts`, a name with words after it, the parts of that line stand on its
  baseline, which is the checkbox's label's, so the words stand on the label's line), `Radio` (one of several; the group shares `name`), `Field` (its `error` directly under its control, its `help` under that: under a help of a few lines the error stood a paragraph from what it is about; `required`: an asterisk in the error colour after the label, for a field that must be filled; the control's own `required` tells a screen reader; `aside`, with `group`: what stands at the end of the label's line, such as an entry's remove button, so it is on the line of the thing it removes and its right edge is the field's, the control's below it) with `Input` / `Textarea` (as tall as its text, 3 to 24 lines; `fill`: a text being written that is the page's work, a summary's prompt, takes the height its column leaves in Cols side by side as `CodeEditor fill` does, with no cap, and stacked it is as tall as its text) / `Select` / `Segmented` (as wide as its options while they fit one row, wrapping
  in its place below that), `Joined` (an input with its button
  attached; the input keeps the room of its placeholder, and where the line has less the button goes under it), `FieldValue` (a value that cannot be changed here), `Chip` (a chosen thing with
  its remove, the Carbon close icon, named by `label`), `Tabs`, `Dialog` (drawn as a panel: its title on a head band; its buttons in `DialogActions`, the
  one foot row of every dialog: right-aligned, the safe answer first and the main action last, an action apart
  from the answer such as delete in `start`, at the row's start), `Confirm` (a yes/no question before something that cannot be undone;
  `variant` colours the yes button), `Sheet` (a dialog that rises from the window's foot across its whole width, at most
  85 % of its height, its title band staying at the top while its body scrolls: what stands beside the page on a wide window
  and opens on demand on a narrow one, the Chat page's numbers below XL; a tap above it or its close button closes it),
  `Picker` (a dialog that lists groups of things to choose one
  from, with a filter), `SortableList` (rows put in order by dragging the handle, by keyboard on the
  handle — space, arrows, space — or by the up/down icon buttons; `onRemove` adds a take-out icon).
- Status: `Status` (a lamp plus a word; never colour alone), `Lamp`, `Tag` (`ok` and `info` are outlined, `warn` and `crit`
  filled: what asks for attention stands out of a list of tags), `Count`, `Counter`.
  `Status`, `Tag`, `Count` and `Counter` take an `href`: a real link (class `fd-link`: the link colour, a dotted
  underline that turns solid on hover and focus, cursor, focus ring) that opens the list the number or word counts,
  with the filter in the address (`#/logs/llm?status=error`). It changes no size, so nothing moves. `Link` is the
  same look around any words; `Rich` puts HTML a page has already made safe (inline markdown) in a span.
  A row that is itself a link (`ListItem`) cannot hold another link: put the link outside the row.
  `Counters` stand in a row, each counter its share of the line; `beside` puts what they add up to (a strip of cells and
  its key, the MCP page) beside them, the counters at their own width and the strip the rest of the line, under them
  while the two do not fit on a line (the strip's 24rem), the counters then sharing the whole line. In a `Hero` the
  counters stand beside the text while both fit, and fill the line under it once they wrap.
- Data: `Schedule`, `Lane` and `Clock` (time as cells: a run is a filled cell in its tone, a planned run a hollow cell with a solid
  outline in the text colour, never dashed, which is the look of what cannot be used; the outline is 2px on cells about 9 px wide or
  more and 1px on a narrower strip, so the hollow still reads as one on a phone), `Meter` (an amount out of a maximum shared by the list;
  `fluid`), `MeterButton` (a small button that shows how full something is, ten cells and its words, and opens its detail:
  the composer's "ctx 42 %"; on a phone its words alone; `widest` keeps the room of its widest words ("ctx 100 %"), the words
  at its start, so it is one width before and after a number comes and the composer's row stays the same), `Gauge` (one reading now with its label and value, for `Rail` `meters`), `Bar` (a span on a
  shared axis: queued, first part, rest), `StackBar` (what a whole is made of: `parts` side by side in their tones out of
  `total`, the `rest` up to it its empty ground, a `mark` outlined over the start (the part of a model's prompt its server took from
  its cache); the key under it names each part with its number, "≈" before a part marked `estimated`, beside a swatch drawn as
  it is on the bar: a part in its tone, the mark as its outline (`Lamp` tone `next`), the rest as the bar's ground, edged on
  the bar and in the key (`Lamp` tone `ground`), so no two swatches look alike), `Axis`, `Chart` (in `metrics.tsx`: a line chart of readings over time, drawn with recharts: `points` in seconds from the start, one `lines` entry per line with its `tone`, `unit` appended to the numbers, `max` a known ceiling such as 100 for a percentage, `digits`; hover or touch shows the values at that moment, never the focus; the key under it is plain HTML), `Cells`, `Code`
  (`maxHeight` scrolls inside that height; `lines` scrolls inside that many lines, the box as tall as they are plus its padding, so a text of that many lines shows whole with the padding under it and a longer one shows that many whole lines, the top of the next in the padding under them, and scrolls: a tool row's arguments and result take 5; `fill`: as wide as its place, not as its longest line, for a box with no buttons beside it in a row of its own, a tool row's arguments and result, so short JSON is no strip at the left of a wide pane), `Tail` (`lines`: a window onto the end of a text still being written; no scrollbar, no scrolling, fades out at its edges), `Command` (`action`: its icon buttons in a column of their own at the frame's top right corner; the command keeps its lines and scrolls sideways where one is longer than the frame, its comment wraps; `wrap`: every line wraps, for output), `KeyValue` (keys beside their values; where the list's box holds more than one pair a line (two need about 51rem), the pairs stand side by side, the keys of one column of pairs at one x, each value as wide as it is (at least 18rem), so short facts stand close, not a share of the row apart; where the list itself is narrower than 26rem, whatever the page around it, the pairs stand under each other as the rows of a table instead, the keys in a column of at most 45% and each value beside its key: the list sits in a box of its own that its query asks), and `Table` with `Tr` and `Td`: `head` names the
  columns, `stack` turns each row into a record of a few lines where the table is narrower than
  640px (`stack="over"`: only where it is wider than its place, below; a stacked row keeps the panel's edge: its lines start where the panel's title and pad start; a table among a form's fields (a benchmark's models) keeps the group's edge, its lines, stacked or not, starting where the group's title and its fields start, with no gutter of its own at its sides; its name (a column with `name`, a run's or a param's; where none has it, the first column with `role: "source"`), if among the first six, heads it with no column name, the cells before it (a switch) at its start and the row's buttons (a column with no name after it) at its end; under that line its facts stand side by side, each its column's name and its value on one line, as many to a line as the width holds, a column with `line` (a job's name with the lines under it, a schedule that names a summary) on a line of its own; a cell that is a line of text (`fill`, `wrap`, `cut`), a cell with a control (a select, an input: as wide as its longest choice, never wider than the line) or a folded description (`Clamp`) takes a line of its own at the end, under its column's name (a text that starts with a status, a job's last result, has the status on its name's line, as a fact, and the text under both); a table with no source column has no head line: its facts start the record and its buttons, a last column with no name, stand at the end of their line; otherwise it scrolls sideways inside itself, in a panel with a soft edge at each side that has more), `stickyHead` keeps the column names at the top of
  the pane that scrolls (use it with `stack`), `fit` is a comparison, whose columns are the things compared (a table at every
  width; past its `minWidth` it scrolls sideways, the row's name standing still; under 640px, where it is wider than its
  place as a table, the row's name takes a line over its values, which share the whole width, a cell keeping 4px at each
  side (a table running across a panel keeps the panel's 20px inset in its rows, its text standing under the title; one in a panel's padded body has that inset already) and a status's lamp 4px from
  its word, so "running" stands whole in a column of four at 390): the things compared, every
  column but the row's name, are as wide as each other: each an equal share of what the name leaves of the row, so a
  comparison spans its place at every width, a rule at the start of each thing compared making it a band of its own
  (on one line where the row holds them so, else the cells wrap; the name on one line where the shares still hold the widest
  compared column on one line (its longest value: the values keep their line before the name does; a sentence in a cell, a
  verdict's reason, and an address are no value and wrap in the room left, nor is a figure's column's own number
  measure: a check's "inodes used on /var/lib/docker" keeps its line beside "41%"), else as wide as those shares leave it,
  breaking between its words and never inside one, so
  never narrower than its own longest word; the shares never narrower than theirs; the name of a thing compared breaks between its words
  where the shares are narrower than it, "test-large · medium" over two lines, so a long model name never makes every table
  scroll), and in every table of the comparison (`columnsWith`) the
  values of one thing compared stand under each other; its cells start at the row's top, so the first lines of the runs
  side by side stand on one line however many lines each takes). `Tr group` with a `GroupHead` in it is the first row of a group of rows (a `tbody` each: the MCP
  domains over their tools; on the Models page a server's model, its totals in the group row, over a row per purpose; a group row whose cells after its name are the group's own facts, as those totals are, is `Tr group facts`, and stacked on a phone it stands as a record does, its name on a line of its own and each fact under its column's name): the group's name is an h3 in the table's own columns, on the raised ground, its description
  in the `Td fill`, so every group reads across the whole width and the groups compare row by row; `GroupHead` with
  `open` and `onToggle` makes the name the button that opens the group's rows, without them it is the name alone (a group
  with nothing to open); `linked` is for a name that holds links (the Models page's server and model, each opening its calls):
  a link cannot stand in a button, so the button is the chevron alone, named by the name, and the name with its links stands
  after it. The group's rows go in `GroupRows open`: closed, they stay in the table out of sight, taking no
  room and reached by no reader or key, yet counted in the columns' widths, so the columns stand where they stand with
  the group open and nothing moves when a group opens or closes. A group row has a band and a strong rule over it, so it reads as the start of a group, never as a
  row of the group above or as a panel's head. Where the table stacks a group row spans the whole row.
- `Parts` joins the parts of one line with dots ("ran 5m ago · next in 3h", inside a `Meta` or a `Text`): the line breaks only
  between parts, and a dot shows only between two parts on one line, so a wrapped line neither ends nor starts with a dot
  (the dot before a part that starts a line is hidden; in a cell that stands right, the dot after a part that ends one). The
  parts of a line stand top to top, so a part that wraps inside itself starts on the line's first line; in a line that holds a
  `Checkbox` they stand on the baseline, the checkbox's label's, as that part is 44px tall with its label in the middle. Where
  a line is cut with an ellipsis the parts run on as text. Every
  dot-joined line of the app is one (the rail's version and live state, a run's times, a call's purpose). Where only text
  goes (an attribute, a label, code), `partsText(...)` joins the parts the same way: the dot glued to the part before it by
  a no-break space; no page joins with " · " itself.
- `Address` shows an address (a URL): where its line ends it breaks after a separator (`:` `/` `.` `?` `&` `=`, never
  inside "://"), so a port or a host name is never split ("http://host-a:" over "11434/v1" in a phone's facts); only a
  part longer than the whole line breaks inside itself. Every address the app shows is one (a model's backend, a call's
  endpoint, an MCP server's URL).
- Content: `List` and `ListItem` (a link, or with `onClick` alone a button that says `expanded`;
  `icon` puts an icon before the title, `action` is a control of its own beside the row), `Message` (`typed`, `says`, `running`,
  `wide`), `Approval` (`decided`, `actions`), `Card` in `Cards` (one form among repeated ones: closed
  by default showing `title`, `status`, `meta` (cut with an ellipsis where it does not fit; `keepMeta` puts it on the line under the title at every width, wrapped, for counts and the like) and `aside` (its buttons, at the end of the title's line at every width); the status and the meta stand beside the title where they fit whole, else on the line under it where the title's text starts, and in a card under 40rem (and with `keepMeta`) always under it, so the cards of a list have one form, that line then taking the head's whole width, under the buttons too; `reveal` opens it, for one just
  added or one with an error; `open` with `onOpenChange` lets the page hold the open state (a card that is also
  controlled by a filter or an expand-all button; `onOpenChange` is also called for an uncontrolled card); `flush`
  takes the padding and gap off the body so a `Table` runs edge to edge; `focus` opens it and scrolls it into view, the card a link points at: on a phone,
  where the page head stays at the top of the page, it comes to rest below the head, as tall as it is compact
  with one row of title and buttons; `below` shows under it, open or closed; a card narrower than 480px keeps its buttons on the title's line and puts the `meta` under it), `Composer` (the message box with
  its send or stop button at the right end of a toolbar row under the text; grows to about twelve lines, then scrolls with a fade and shows an expand/collapse icon; `leading` for buttons on the left of that row (the send button keeps its place at the row's right end, whatever `leading` holds; where its buttons do not all fit beside it, they wrap among themselves and the send button stands on their last line, beside the buttons that wrapped, never alone; a window of 390 px puts the context meter and the send button on that second line, with a number or without: a choice; react-dropzone's file input in `leading` stands out of the row), `above` for what stands over the text: attachment chips, a reason they are refused), `AttachmentChip` (a file as a chip: picture or file icon, name cut with the tooltip, size and lines; `href` opens it in a new tab, `onRemove` adds a remove button, `error` marks it refused), `AttachmentImage` (an image shown as itself with name and size), `AttachmentRow` (them side by side, wrapping), `DropOverlay` (and `Pane`'s `drop`: react-dropzone's root props plus the over state; files dragged over the pane show the overlay), `Fold`, `Notice` (`tone`), `Empty`, `Hero` (`compact`: one of several side by side, e.g. a card per summary), `Prose`
  (Markdown already made safe HTML), `Clamp` (three lines, then "show more").
- Markup made outside React (Markdown in `Prose`) uses `commandHtml`, `iconButtonHtml` and
  `setIconButton` to write the same command block and icon buttons; `Prose` fills in their icons and hints.
- Words: `Text` (`kind="data"` or `"label"`, `tone`, `wrap`, `nowrap`, `keep`, `whole`, `block`), `Meta` (`clamp`: a text a
  machine wrote, such as the first line of a run in a row of the jobs, in at most three lines, the whole text the tooltip of
  cut text; whole in a table's stacked rows),
  `Heading`, `TitleLink`, `ErrorText`, `EntityLink`.

`EntityLink` is how one thing names another: an approval's source chat, a run's job, a call's chat, a tool's
server. It is a link with the icon of what it names (`kind`: chat, job, summary, run, approval, proposal, call, server,
model, worker) and opens that thing where it already lives (`href`). Every place that names another entity uses
it, so such links look and act the same; a name that is not a thing of its own (the owner, a timeout) stays
plain text. A link is one line: a name wider than its room is cut and gets the tooltip of cut text; it asks for no room at its
least, so a long name never makes its cell, its column or its line wider than its place: a squeezed column cuts it (the name of a job or summary has any length and wraps instead, its icon staying at the first line); `mono` is for ids. `EntityList` puts several in one line of text ("a, b, c") and keeps each comma with its link, so a line never starts with one; `lead` is a word before them ("in") that stays on the first link's line. `EntityTail` is a link with text after it ("server · tool") as one unit: on one line where its room holds both, else the text stands under the link, whole (a unit that never broke made a table's cell wider than its column); only a link wider than the whole room is cut.

A chosen thing looks the same everywhere: the raised ground in a one-pixel lime frame (a selected
`ListItem`, a `Row current`, a `Tr selected`).

## Layout system

Every screen uses the room the window gives it the same way. The canvas it comes from, with the five templates
drawn at each width: https://claude.ai/artifact/X6fZVgdixGV3BUMhPntdV5

**Width classes.** A layout asks how wide `Main` is (a container query on `.fd-main`, named `fd-main`), not
the window: main is the window less the rail (212px) and the padding (56px).

| class | main is | what changes |
|---|---|---|
| S | under 640px | one column; tables of records stack, a comparison stays a table: where it does not fit so, each row's name over its values, which share the width, or, with a text among them wider than the place side by side, under each other |
| M | 640 to 1023px | one column; sections become a select |
| L | 1024 to 1439px | a list or a table beside its detail |
| XL | 1440 to 2239px | a lead column and an assist column side by side |
| XXL | 2240px and up | a log beside what waits for the owner (Approvals) |

**The chrome by the window.** From a window of 1024px the rail stands at the left, the pages listed in it. Below that (a
tablet, a phone) the rail is a band over main (the mark, the automation switch, the gauges in a row of their own) and
the pages are the bottom bar, so main has the whole width of the window: at 768px main is 712px, enough for a table to
stay a table. On a tablet every page of the bottom bar is in view and the panes still scroll each on their own; on a
phone the page scrolls, the band goes up with it and the bar scrolls sideways, a soft edge on the side that has more
pages (the scroll shadows of a table that scrolls sideways).
What the pinned chrome covers, the scroller keeps clear (`scroll-padding`, never a margin on one element): the page's scroller
(the root on a phone, `Main` otherwise) keeps `--head-compact` (the sticky head once compact) free at its top, and the root keeps
the bottom bar's height free at its foot below 1024px. A link, a key, a focus or `scrollIntoView` that brings a thing in
therefore leaves it below the head and above the bar, on every page; ui-states.spec.ts scrolls every opener to the window's top
and foot and fails one that lies under either (`scrolledClear`).

**Measures** (tokens in `tokens.css`). Content fills `Main` at every width: no table, pane, form, panel or text stops at
a width of its own, so a wide window shows more, never a strip of content beside an empty half. Prose keeps a reading
measure in one place only: a `Column measure="prose"`. A page head's title and note and the line over a page's columns
(`Cols lead`; with `Cols title` the columns' heading, the lead beside it on its line) run the whole line. A `Notice`'s text takes the notice's width, its action right after it.

| token | | for |
|---|---|---|
| `--measure-prose` | 46rem | a `Column measure="prose"` |
| `--measure-control` | 26rem | a one-line control that stands alone (a filter over a list) |
| `--measure-number` | 10rem | a number field that stands alone |
| `--field-min` | 24rem | the narrowest cell of a form's field grid: a label, its control and its help |
| `--assist-min`, `--assist-share` | 24rem, 30 % | an assist column: Write with AI, the detail of a row, a test |
| `--assist-table` | 40rem + 2px | an assist that holds a table not measured on one line (in a closed fold, under 640px), or bars on a shared scale (an `Axis`): room for its cells on one line (40rem) and its panel's two sides, where the lead keeps at least as much; a measured table gets what it needs on one line instead (`--fd-assist-need`, never under `--assist-min`), up to half the row |
| `--pane-side`, `--pane-side-wide` | 300px, 440px | a side list |

The kit applies them by itself: an input or a select that stands alone (a filter over a list) stops at
`--measure-control`, a number at `--measure-number`; in a form (the field grid, `FormGrid`) a control fills its cell as
its label and its help do, so a field is one block of one width, and a number keeps the number measure; a text box and
an editor fill their cell. A text box is as tall as its
text (three lines at least, 24 at most, then it scrolls). A block of code (`Code`, a `pre` in `Prose`, a `HostCommand`,
an output, a traceback) is as wide as its place, as every part is (a `Command` with buttons beside it is as wide as its longest line, so its
buttons stand right after it and never across an empty box); a line longer than its place scrolls sideways. Names and values (`KeyValue`, a run's facts) are
pairs, a name and its value on one line, each pair as wide as it is: the pairs follow each other on the line, a regular
gap apart, as many as the box holds, so a run's facts read as one sentence across a wide panel; in a box under 26rem
the pairs are the rows of a table, the names in a column and each value beside its name. No paragraph anywhere ends on
one short word alone (`text-wrap-style: pretty` on the whole app).

**Columns.** `Cols from="m" | "l" | "xl" | "xxl"` holds the columns of a page. From its class up they stand side
by side (`m` is the upper part of M: from 61rem of main, where the narrowest lead, 36rem, and an assist, 24rem, fit side by
side; a form, an editor or a reading pane and its assist use it; a table and its detail wait for `l`, since a table under
640px stacks) and each scrolls on its own; narrower they stand under each other at their own heights and scroll
together (on a phone the page scrolls). A column is a `Pane`, a `Panel` or another `Cols`. Side by side the columns
share the row: an assist (`Pane assist`, `Column assist` or `Cols assist`) takes `--assist-share` of it, never less than `--assist-min`,
and the lead takes all the rest; columns without an assist share the row evenly. No column stops at a width of its own.
Side by side a framed column (a `Pane`, a `Panel`) is as tall as its content, up to the window's height (then its body
scrolls): a short column (a run's detail, two runs, a short list) is no tall empty frame beside a long one. A
`Column` has no frame and keeps the row's height. A `Column assist` holds more than one part in the assist column (Write
with AI and a check's settings under it): it scrolls itself, its parts keep their heights, and a pane in it is at most the
column's height, so a conversation in it scrolls with its composer in view and the parts under it follow. An assist that holds a table takes the room its table needs to keep its
cells on one line (Table measures it, its text whole too: `--fd-assist-need`, never under `--assist-min`; one not measured, `--assist-table`) where the lead
keeps at least as much, else half the row, and no more than that need: its share would widen a list of short rows while
the lead's comparison wrapped (at 3440 the runs stood 952px beside a run whose reasons wrapped, where 726px hold them). So
the runs beside a job or a benchmark, the findings beside the Dashboard and the roles beside a new benchmark run stay rows
of one line, never blocks (at 1920 the roles stood two lines a row in 642px and their pane scrolled beside a short form;
818px hold both whole). Where the lead holds comparisons (a run's results) that do not stand on one line in what such an
assist leaves it, the columns stand under each other as below their class (`data-stacked`, which Table sets): a list
beside a comparison never narrows it to wrapping cells (at 1920 the runs beside a run of four models left each model
188px and its reasons three lines; under it the run has 1652px). An assist whose table is not measured on one line (its
place under 640px) counts with the width it has: at 1440 the runs stood 384px beside a run whose results wrapped. So does an assist that holds bars on
a shared scale (an `Axis`: the timeline beside an LLM call), whose rows read as a table's: each row's kind, name, tokens
and time on one line over its bar; where the row is narrower it takes its
share and no more, its table two lines a row or stacked as in any place under 640px: the lead is the page's subject and
never the narrower column for the sake of a list beside it (a run's results, a summary's run). A thread fills the
height, its composer at the foot. A conversation in an assist column (`Scroll fill`: Write with AI beside the script, Fix
with AI beside a failed run) is a framed column as any: as tall as its content, the composer right under the last message
(the idle pane: its line, then the request), up to the window's height, where the conversation scrolls in what the
column leaves and the composer stands at the foot; stretched to the window's foot an idle Write with AI was a tall empty
box between its line and its request. Stacked under the lead it keeps its limit. An `AssistSlot`
in the lead column, or in the body of a lead `Pane`, marks where the assist column stands while the columns stand under
each other (Write with AI and the settings under the test run, before the numbers and the runs); without one it goes after the lead. A part after a slot comes after the assist column, also when it is an assist
itself. A column that lends its parts so is no container meanwhile: its tables ask
main about their room and stack as main does. A `Cols` inside the lead column splits it once more from its own class up; then
its columns scroll, and its first is the one the page head follows. `Overview` is a grid of cards, each at least
22rem, as many columns as fit (one to eight); a card never grows across a row on its own. Where the cards take more
than one row the rows are even, each card an even share of its row: 4 cards where 3 fit stand 2 and 2, 5 where 4 fit 3
and 2, so no card stands alone in a last row while the count allows another split. An open `Card` takes the whole row.
`Overview wide` adds a panel that reads across after the cards (the Dashboard's clock): under them, the cards sharing
their row, while its place is narrower than 85rem (a card, the gap and a lane of the clock on one line); from there
beside them, the cards a column of a third of the place, the panel 62rem at least, the two one height, their tops and
bottoms level (as the panels of any row). `Overview fill` lets its items share their row whatever
their count (charts: one takes the whole panel). A `Column` in `Cols` is the place its tables and an
`Overview wide` ask about, not main. Where an assist column stands between the parts of the lead, the keyboard still
goes through the whole lead first, then the assist (the order of the page's source: `reading-flow` cannot reorder
parts that a pane lends to the columns). On a phone the way back, the title and the head's buttons (one as it is, two or
more as the "more actions" menu) share one line, the meta under it.

**Five templates.** Every page is one of them.

- *Workbench* (New check, a script and its test run; a summary's form, its prompt): the editor (a summary's prompt,
  `Textarea fill`) leads; the assist column (`Column assist`) holds Write with AI (a summary: the jobs it sums up) and the
  settings under it from 61rem of main (`Cols from="m"`, a 1280px window), both under the test run below that; the
  charts and the runs under the script. (The settings under the script left the column under an idle Write with AI empty
  at every wide window and ran below the window's foot; a column of their own beside the script at XXL left a block of
  empty room under the shorter of the two; a summary's three groups in columns of one form left holes beside the short
  ones and most of a 3440 window empty under them.) Side by side the editor takes the height its column leaves; stacked
  it is as tall as its script, 6rem at least. The settings' controls stand outside the form and name it (`form`), so
  required and Enter work on them as on the fields in it.
- *Section form* (Settings, a job's form, a check's parameters): a side list of sections (`Panes` > `Pane side`; a
  select below L of main, above the form), the form taking the rest of main. In Settings the section's description is the
  form's first line (so the section's head is one band at every section, whatever its description's length) and its
  groups are panels of a flow pane (`Pane flow`, `FormGroup panel`) in the *panel grid*: tracks of 40rem at least, as
  many as the form's width holds, an even share of it each, whatever the number of panels, so every section stands on the
  same tracks at one width (a section of one panel is one track wide, not the whole form). One panel to a track, along a
  row and on in the next, a connection's test right after the group it tests (beside it, or under it in one track); the
  panels of a row are one height, their tops and bottoms level. A panel that ends its row short of the last track (the
  last panel, or one a whole row's line follows) takes the rest of that row, so no track beside it stands empty (at 3440 a
  model's Advanced stood alone under the first of four tracks); every panel before it keeps its track. A line that is no panel and a panel of cards (a list of
  entries) and a panel of a table (a list of entries: its text takes the rest of the row) take the whole row, the panels
  after it going on under it. The groups of a form inside a panel
  (`FormGroups`: the settings of a check or a summary) fill that panel instead: columns of 40rem at least, as many as fit
  and never more than there are groups, each group whole in one column, read down the first column and on in the next,
  the columns ending as evenly as the groups allow. The buttons of a form are the discard icon and then save (or create), side by side at the right edge of the
  head of what the form is: the page head on every page whose form is the page (every Settings section, a check, a
  summary's form, a new check or summary), the pane's head where the form is one pane of a page of panes (a note's edit,
  where edit and delete stand on the note). Discard drops the changes: a form that is the page itself (Settings, a check)
  gets its fields back as saved and is pressed only when something changed; a form opened for an edit or a new thing (a
  note's edit, a summary's form, a new check) goes back where it was opened from, nothing saved. No form says "cancel"
  (a dialog does, beside its own button); the groups
  inside an entry's card (an MCP server, a Telegram bot) stay sections of the card, titles over a hairline; the test of a
  connection (a model's, the judge's, the Telegram bot's: `useConnectionTest`) is a part of the form's columns as its
  groups are, a `FormGroup panel` of its own titled Test connection right after the group it tests (`FieldGroup assist`,
  `Slots assist`), never an assist column beside the form: at 1920 that column held the test alone over an empty column
  while the form's groups stood in one long column (the bot's fields are the Outputs form's own groups, Telegram and
  Messages, its test after the Telegram group, and what the bot is the section's line over the form, never a note inside
  a group); an MCP server's tests stay in its card, at the foot of its Connection group.
  Every form has one pattern, the field grid (`FormCols`, `FormGrid`): a cell is a field, its label over its control and
  its help under it, at every width. A row has as many cells as fit at `--field-min` each, and the cells of a row share
  it: every row runs from the grid's left edge to its right, so a group of fewer fields than its row holds is not a few
  cells at the left with the rest of the row empty (two fields of a panel as wide as the window are half a row each, and a
  group of one field is the whole row, at 3440 and at 1280). The full rows have cells of one width; the last row, of fewer
  cells, shares its row among them. A control fills its cell (an input, a select, a text box), a number keeps the number
  measure. The fill check of `ui-check.ts` (`fillFaults`) measures it in every state of every page: a row of a field grid
  that ends short of the grid's right edge is a fault.
  A field of `FormWide` (a text box, JSON, a list) and any part that is no field (a group of buttons, a group in a group,
  a list of entries) takes the whole row. The fields of an entry of a short list in a form stand side by side on one
  line, each label over its control, sharing the line from a number's measure up (`flex="1 1 var(--measure-number)"`),
  a secret's field from a control's (`--measure-control`: its input keeps the room of its placeholder and its clear
  button stays beside it). The entry's fields share a box of their own from a control's measure up and its remove button
  (`IconButton toEnd`) ends the line; where the fields need the whole width (a phone) the button stands under them, at
  the line's end. An entry whose error is about one of its fields (a condition's value) gives that field the error and
  the remove button: a `group` Field holding an `Inline nowrap` of its input (`flex="1 1 0"`, filling what the button
  leaves, as a field's own input fills its cell) and the button, the fields standing by their tops, so the error stands
  under that field alone.
- *Thread* (Chat): the messages and the composer fill the thread's pane, at every width; every message starts at the
  pane's start, so a question and its answer read down one edge; yours is the framed one (at most 85% of the pane), its
  name a chip like the assistant's. The thread leads a `Cols from="xl"` beside the conversations
  (`Pane side="wide"`); its head's `meta` says the channel, the messages and when it changed. The conversation's numbers
  (the server and model, what fills the context, the speed of the replies) are its assist, `Pane assist beside`: an
  assist that stands only beside the lead, never under it, since below its class it is drawn nowhere and its
  page opens it in a `Sheet` instead (the composer's `MeterButton`). The thread fills the
  height in every width class, its body scrolls (the page head follows it) and the composer stays at its foot. A
  conversation opens at its end and follows its end while the answer streams in (`Pane thread`), until the owner scrolls
  up; "jump to latest" then stands in a row of its own over the composer, at its end, while the answer still comes. A question sent follows its
  answer from the end. Its head is `PageHeader still`. Under each
  answer stand its numbers (reply tokens, tok/s, the first token's wait, the prompt and what of it came from the cache,
  its steps and tools as a link to its calls) and its icon buttons: copy, regenerate (the last answer), branch. A chat
  on a page (Write with AI beside a check's script, Fix with AI beside a failed run) fills its assist pane's width, its
  composer to the pane's edge (the pane is a share of the row already, so no prose measure in it), and is as tall as its
  messages up to the window's height.
- *Records* (Benchmarks, Approvals, the logs, the jobs, the proposals, MCP, the Gallery of examples): the table fills its column; the detail of
  the chosen row is the assist beside it from L (under it below). What waits for the owner comes before a log of what
  was done (the approvals waiting on Approvals: at the start of the row beside the audit log, over it narrower), so it is in
  view when the page opens. A column says its role (`TableColumn` `role`), which
  gives it one width on every table: `time` 10.5rem (a day and a time of day on one line), `status` 8rem, `source` (a job, a model, a tool) asks for 14rem of
  room, `number` `--measure-number`, standing right (its cells are `Td right`); any column may ask for a `room` of its
  own. A row has one text column (`Td fill`: a description, a result, a prompt, a message) and it stands last; the row's
  buttons (run, add, explain) stand right before it, beside the facts they act on and the text they make; a list of
  settings entries (the LLM servers, the MCP servers) ends its row with its remove button, after the address, in the
  list's order below, so its facts and its address span the pane. Where a table's place is 640px or more, every cell stands on one line (a name, a schedule, a time and its
  date, a status, a number, the text), each column as wide as what it holds, side by side from the table's start. The
  text, a paragraph (a finding's detail, a traceback) or lines (a check's last result, what an example does), takes the
  rest of the row (two texts share it evenly), so a table of records spans its column at every width: the text reads on
  fewer lines and is never cut or wrapped while the row has room, and the row's buttons, before the text, stand by the
  row's words at every width, never a wide window's width away from them at the row's far end. The facts before the text are never
  stretched apart: each is as wide as what it holds. A table without a text column (figures, a run's facts) ends at its
  last column and the rest of the row is an empty cell, the head's rule (and a sticky head's band) running to the row's
  end, so short figures are not spread across a wide row. A table of figures that stands alone in its place (the Models
  page: a row per server and model, its calls, tokens and speed) gives the column of its rows' names `grow`
  (`TableColumn`): the table spans its place and the room is shared, the name's column and the figures' columns each as wide as
  what it holds plus its share of the spare room (the table's own sharing, by what each holds), the figures right-aligned in
  theirs, so a name never runs a window's width of empty before its figures (at 3440 the Models table's name stood 2100px
  from its first figure). The fill check of `ui-check.ts` fails a row whose name and the next cell on its line lie more than
  a third of the table's width apart (`fillFaults`). `Table` measures the table at its content's width and
  holds each column at that width, so a cell that wraps inside (a paragraph, a clamp) is not squeezed. A paragraph in a
  cell (a model's error under its name) wraps at the control measure rather than stretch the row. A cut line (`Td cut`)
  takes the rest of the row itself. All this holds only where it fits: where the cells on one line add up to more than its
  place (the Gallery's examples at 1440), `Table` marks its wrap tight (it measures the table with its cells on one line
  whenever the table or its place changes size, or what its cells hold changes: a link that loads its name, "run #41" then
  "run #41 of daily", in a table whose width stays, read "run…" in the column held at the shorter name; or the fonts finish
  loading: measured in the fallback font, a rule's long name was held 40px short of its line), and there the cells wrap and share the width, the text taking the rest of
  the row and keeping 20rem (several texts in a row, a run's verdict for each role or a rule's conditions and its actions,
  share it evenly, 12rem each: the longer text never takes the shorter one's room), so a table
  never scrolls sideways for want of a wrap. Even there the columns that still fit on one line keep it: what the place
  has beyond the table at its narrowest (the text at its 20rem) goes to the columns, the one that needs least first, each
  at its width on one line (a check's schedule at 1440). A table with a text keeps one line a row only where every one of
  its other columns (the facts) keeps its line so, but a column of whole parts (`breaks`: a call's tokens and its two times,
  the purpose of a call, a role's categories), whose parts break onto lines of their own where the row is tight, never
  inside one (the column is never narrower than its longest part: at 1920 a role's "Chat domain pick" stood "Chat domain"
  over "pick"), so a call
  at 1280 is one row with its times under each other, not two lines with the prompt under the facts; where one does not
  (the Approvals audit log at 768 and 1280, the Jobs list and the LLM calls at 768) its rows are two lines: the facts stay in their columns under their names, and the text
  goes on a line of its own under the facts, across the whole row (its words start where the row's first fact's start), so a detail, a prompt or a message reads on a full line
  instead of a strip beside squeezed columns. Each fact's column is as wide as it holds on one line where the row has the
  room (the rest of the facts' line stays empty, as a table that hugs its facts); where the row has less, the columns
  share it as a grid shares it, each at least as wide as its longest word or whole part, and wrap between words. The
  column names wrap between words too, the band of the head runs across the whole row, a list's row with one text has it
  as the line under the facts with no name (its column name in bold at the start of every row was a column of the same
  words down the list), and in a row with two texts, or the one row of a record's facts (a run's MCP domains), each text's
  column name stands at the start of the text instead of in the head, so the row says which is which and what the line is
  (a text of lines keeps its name beside its first line, not on a line of its own above them), the row's buttons stay on
  the facts' line and a group row spans the row. A table with so many facts that even
  so they need more than a tablet's width puts the facts that go together in one column with `Parts` (the audit log's
  "approval · decided by" and "action · target", as the Jobs list's "schedule · next run"). In a table whose rows are two
  lines a row, a column with `grow` (a rule's name) takes what the facts' line leaves, so the facts span the row instead of
  hugging its start, while the other facts keep their rooms: their columns stand at one x in every list of the same
  columns (the Rules page, a check's rules, the firings), however long the names in each. A table with no text whose
  columns' rooms hold it past its place is crowded: the rooms go; a table of records (`stack`) whose facts are wider than
  its place even so (on two lines a row, or at their least) stacks its rows there as it does under 640px, a row a block, so it never scrolls
  sideways (a style query on its container; a browser without them scrolls it sideways instead). A table whose head grows its card (`stickyHead` in a panel) is
  measured with the card held to its place, so the card does not hide that the table is too wide. Tables that list
  things of one kind one under the other (the checks and the summaries of Jobs, the tables of a comparison) name one
  group (`columnsWith`): each column is as wide as the widest of it in any of them, so the columns stand under each other;
  where matching the widths makes one of them wider than its place they go tight together and keep their own widths.
  Under 640px the cells wrap and the columns share the width by what they hold, the text column counting as 40rem at
  most, so a long text does not leave the columns beside it at their least width; a table of records stacks there
  (`stack`), a row a block, each cell under its column's name. A table of records that stacks only where it must
  (`stack="over"`: a rule the chat drafted, which stands in the chat's column as the row it will be in the Rules list)
  stays a table with its column names there while its place holds it, and stacks only where it is wider than its place
  even so. With a text, under 640px it stands two lines a row, as a crowded row of 640px or more does: a place under 640px
  holds no text beside the facts (in the chat's column at 1280 a rule's four columns shared 535px, and a command of two
  lines broke word by word in 117px), so its facts stand in their columns under their names and each text across the row
  under them, its column's name at its start; it stacks where its facts are wider than its place even so. With no text
  its cells wrap. The stacked rules ask what they asked before `stack="over"`, "under 640px, or stacked"; what keeps such
  a table one under 640px are blocks of their own that ask about style (they undo the stacking, and hold its two lines a
  row). A browser without style queries never applies those, and stands the drafted rule under 640px as every other
  table of records there, as before: Firefox before 151 (and its ESR) reads the style() as unknown and stacks it, a row a
  block; Chromium and WebKit read a query with a function they do not know as false (Chrome 105 to 110, Safari 16 and 17:
  their tables of records never stacked, and scroll sideways), so there it is a table whose cells wrap and that scrolls
  sideways where it is wider than its place. At 640px and more it is a table as every other, with two lines a row where
  they hold. The e2e stack-over plays both readings. A table keeps the rooms (and the time's and status's
  widths) where its place holds the rooms of all its columns (`roomsOf`: each column's room, else its least width, else
  its role's, else 8rem); narrower, every column squeezes at once, a name breaking between its words: one step, never a
  few columns at their room and the rest crushed. A column name of parts ("purpose · model") breaks between its parts
  there. Column names stand at the foot of the head row, so a name that breaks keeps the others on its last line. A time
  is the date and the time of day (`Stamp`) on one line where the cells are, the day over the time where its column
  squeezes; a dense table (the app log) shows the time of day alone. Every time in the app is on the 24-hour clock
  ("14:05:09", as the charts' axes): one clock everywhere, and a day and its time keep one line in a phone's column. A list puts its columns in one order: the switch,
  the name, the values (a schedule, a setting), the text column, the buttons; a log the same: the time, what it is (a
  purpose and model, a source), its state, its numbers, the text last (an LLM call's prompt or answer, whole; a log
  line's message), so a row's facts stand together; two tables of one list (the checks and the summaries) have the same
  columns with the same rooms, so their columns stand under each other; a job's last result is its state and when it
  ran (two links in one `Status`), then the run's first line, whole.
  A run's findings are a table too (`components/Findings`): the severity, the run they came from where several runs
  share it (the Dashboard's), the finding (its title, the detail, the evidence) as the text column, its Explain button.
  The head sticks. A list that never has a
  detail of a row (the jobs, the proposals, whose open card shows two versions of a script side by side; the LLM calls,
  whose rows open a page of their own; the app log, whose rows unfold in place) is one column. The MCP tools are one
  table of group rows (`Tr group`), a domain over its tools, never tiles; its columns are the switch, the tool, its domain
  (where a tool moves to another), then what it does, the text; the tool picker of a job keeps that order: the tool, its
  settings (treat as, policy), then what it does; stacked, a group row stays one band: its
  buttons on its first line (its own at the start, the group's edit at the end), its name and its text a line each
  under them.
  A comparison (`Table fit`) is a table at every width, never stacked: its columns are the things compared (the runs or
  models of a benchmark side by side; Benchmarks' compare), one table for the comparison with one row for each fact, so a
  run's values stand under each other all the way down and a row reads across the things compared. Its cells start at the
  row's top. Its compared columns are as wide as each other, an equal share of what the name column leaves of the row, so the
  values of a row read across at one spacing and a wide window gives each run more room, never an empty rest; a rule at
  the start of each compared column, head to foot, makes each run a band of its own, so a value is read in its band
  however far the bands stand apart. Figures compared (role `number`: a check's value and its limits) are the exception:
  each column is as wide as a figure's column in any table (the number measure, or the widest figure where that is wider),
  never a share of a wide row (at 3440 a check's five figures stood 360px apart, a band each), and the rest of the row is
  left at its end, its rules running on to it and a rule closing the last band, as any table leaves it. It is
  measured as any table: one line where that fits, its cells wrapping where it does not; where it is
  still wider than its place (its `minWidth`, a column's least readable width each: 8rem, a figure and its unit on a line,
  so the name and four models share a tablet's row) it scrolls sideways, its first column
  (the row's name) standing still at the start, so a value is never read without its name. The runs beside an open run are the assist column, such a table
  too. In a place under 640px (a phone, a narrow pane) a comparison is a table as anywhere where its values at their least
  fit beside the row's name (a check's six numbers in the 570px of the Workbench's lead at 1280); where they do not, it
  stays a table with its head: each row's name takes a line of its own over the row's values, and the things compared share the whole width in columns as wide as each other,
  so two or three models (a check's value and its limits) are read side by side at a glance; at 390px the row's name beside
  them left one model and a sliver of the next behind a sideways scroll, and blocks of a name over each value were no
  table to read across. A check's numbers are such a comparison: each row one figure with its value, its limits and its range.
  Where a comparison has a text among its values (a verdict's reason, a `p` in a compared cell) and those values on one line side by
  side (the compared columns as wide as the widest of them, summed: `data-measure="text"`) are wider than its place, the values
  do not share the width either (four levels of a reason in 390px made cells of 450px, a word a line): each row's values stand
  under each other (`data-crowded="values"`, set by `stackValues`), each on a line of its own under the row's name with its
  column's name before it, so every value keeps the whole width; a comparison of the same group with no text keeps its columns.
  The panels of comparisons of one page (a benchmark run, runs compared, a model's levels) stand in the *panel lanes*
  (`PanelLanes` in a bare pane): as many columns as each still hold what the widest comparison among them needs to stand
  its cells on one line (Table measures it, a verdict's reason whole), one where none does, 40rem at least and never more
  than there are panels, sharing the width evenly. Columns nearest the need, narrower too, wrapped the values they
  compare: at 1920px two columns of 818px stood a run's levels three lines a cell and at 3440px three of 1046px did, where
  one of 1652px and two of 1578px hold them on one line.
  Each panel stands whole in one column, read down the first column and on in the next, the columns ending as evenly as
  the panels allow, so a long one (the scenarios, many rows) is one more panel of a column. In a grid of rows it stood
  one track wide under the others with the rest of its row empty at 3440px, or stretched the short panels of its row to
  its height; across the whole row a comparison of two runs stood each value 1458px from its name. A list of folds (a
  model's scenarios, its hardware while played) opens and closes, so the page sets the lanes itself: `PanelLane` in
  `PanelLanes`, the comparisons in one lane and the lists of folds in the next, side by side where each gets 40rem and
  that is nearer what its widest comparison needs, under each other in their order otherwise; a fold opened lengthens its own lane
  only. In lanes the browser fills each fold opened moved the panels after it to other columns, and under the lanes
  across the pane the scenarios left a hole the height of the levels beside the facts at 3440px. What the model is (its
  facts) then spans the pane over both lanes.
- *Overview* (Dashboard, a summary's cards; charts in `Overview fill`):
  `Overview`, cards of at least 22rem, as many columns as fit (at most 8), the rows even where there is more than one,
  the cards of a row one height (a closed card's head and a hero's text take the room, its buttons at the foot).
  An open card takes the whole row. The Dashboard's findings are an assist column beside the cards and the clock from L, under them
  below; the clock is the `Overview`'s wide panel (`Overview wide`: beside the cards from 85rem of its place, under them
  below). The lanes of the clock (`Clock`) share their columns where it has 40rem, as a table's rows do: the names,
  the time axes and the notes stand under each other. The note column takes the widest note on one line where the room
  allows and the axis takes what is left, at least 6px a cell (a phone's strip), so a job's result reads on one line
  before the axis grows; a note whose result and times do not fit its column on one line puts its times under the
  result rather than break it. Narrower than 40rem (a phone, the clock beside the findings at 1440) a lane's name, its
  axis and its note each take a line.

**Regions.** A region (a `Panel`, a `Pane`) is set apart by its frame (`--frame`), not by its fill. Its head is a
band (`--band`, `--band-height` 48px) with the title centred on it. Where its `aside` is icon buttons (in `Actions`) they
stay on the title's line: the title and its `meta` share the rest of it, the meta going under the title where the two do
not fit beside each other. The title's line is the band's height whatever wraps under it (a meta, buttons on a phone),
so a head that grows keeps its title where a one-line head has it, level with the title of a head beside it, and the
aside stays on the title's line. A head with no title starts its `aside` at the band's start (the key of a table's colours
reads where the table's rows start; at the band's end it stood 2100px from the column it explains at 3440).
A control in a band (a button, a field, a filter) is the small size, 32px, so it keeps
8px clear of the band's rules as the title does. A form group's title is 18px over a hairline.
A panel that stands inside another region is `Panel inset` (a group of a generated form inside another, a command
waiting in a card, the tools of an MCP server in its Tools group): it takes the fill of a control, `--bg`, so it reads as
a well sunk into the region it stands in, the one frame a region may hold, never a second region beside it. A table in
an inset panel among a form's fields (the models of a server in Settings) keeps the inset of a table in a panel, its first
and last cells off the panel's border, where a table standing bare among the fields starts and ends with them.
A link's underline stands under the descenders (`text-underline-offset`), so a name's underscores stay visible. A switch
that is off is framed in the text colour, as its knob is.
An empty region says so in one line inside it, never as a hero. A dialog or a picker dims the page under it with
`--backdrop` (82 % of the page colour), so what is open reads on its own.

## Tones

`ok` = fine or on, `warn` = warning or waiting, `crit` = critical or failed, `info` = info or running,
`off` = nothing to say. Each has a fill (lamps, cells, tags) and a text colour that stays readable in
both themes. Lime is both the brand and OK: when the server is fine the screen is lime.

The hazard stripe (`Hazard`, `hazard=` on `Panel`, `Approval`) is only for things that wait on the
owner: a pending approval, a critical summary.

## Words

Buttons, nav, field labels and status words are lowercase mono: "run summary now", "approve all". A status word never
breaks inside itself, whatever the cell around it breaks.
Page titles are written in normal case (the header uppercases them). Proper names keep their case.
## Icons

Icons are Carbon (`@carbon/icons-react`), and only the kit imports them: `icons.tsx` names each one the
kit uses, and pages pass a name (`icon="save"`) to `Icon`, `Button`, `LinkButton`, `IconButton` or `IconLink`. A new
icon is a new name in `icons.tsx`. An action that repeats (in a row, a toolbar, a list) is an icon alone,
with its word as the accessible name and the hint shown on hover or a long press, never for the focus (`hover.ts`: Tab, a
click that leaves the focus on it or a dialog that focuses its close button shows none). The one main action of a page
is an icon and a word. The pages in the rail and the bottom bar each have an icon, and so does each section of
the settings page (`general`, `model`, `worker`, `storage`, `outputs`; chat, jobs, logs, approvals and mcp
use the icon of the page of that name). No emoji, and no letters or numbers standing in for icons.

## Type

Every `font-size` is in `rem`, never `px`, so one number scales all text: the root font size, 16px in
`tokens.css` and then set from the server setting `general.root_font_size` (`setRootFontSize(px)`, called by
the app once it has loaded the settings and by the settings page after a save). The display styles (the
logo, page titles, counters) are their size in px ÷ 16, so at 16px they are what they always were; the
other styles are their old px size ÷ 14, so body text is 16px. Spacing, widths and paddings stay in `px`.

No text is smaller than 0.9375rem (15px): meta lines, labels, table heads, a chart's ticks and key and the bottom bar's
words included (14px mono read as fine print beside 16px body text). Help under a field is sans 0.9375rem (15px, `.help`,
`fd-field-help`), not mono, so it reads as a sentence. `Meta` (mono)
is for data about a thing: a time, a size, a count, an id. A sentence that explains (what a part does, what to do
next) is `Text`, sans like the help, never `Meta`; a panel's sentence on how to read it is its `note` (under the
head, sans), never its `meta`. Paragraphs, help and the values of a `KeyValue` break with `text-wrap: pretty`, so
their last line is not one short word (only there: it has a cost, so not on every element). A chart's key (`Legend`) is words, so it is sans too; the
label of a block (`Labeled`) has the type of a field's label (mono 0.9375rem), so a label reads the same everywhere.

Text keeps its contrast: all text is in the text colour or a tone's text colour, never a muted grey, and every text
colour reads at 4.5 : 1 or more on every surface in both schemes; nothing that carries words is made see-through. A
machine's comment over what it said (`Code` `comment`) is italic, not dimmer, and so is a field's placeholder: in the
fonts' own italic faces (IBM Plex Sans and Mono 400 italic are loaded), never a slant the browser makes of the upright
face, which draws thinner and blurred. The line under a pane's title (`meta`) is mono 500, so under the 600 title it
reads as strongly as the text in the pane. A button, field, switch or checkbox that
cannot be used is drawn plainly (no fill, a dashed frame) in the text colour, never faded.

## Text that is cut

A text cut by its width (`text-overflow: ellipsis`) shows its whole text in a tooltip when the mouse rests
on it for half a second, never for the focus, as the hints (Escape, scrolling and clicking close it).
`TrimTips`, mounted once by `Shell`, does this for the whole page: it asks the browser whether the element
under the pointer is really cut, so a part only has to use the ellipsis (`TitleLink
truncate`, `EntityLink`, the title and the peek of a `Fold`, the meta of a `Card`) and a text added later is covered the moment it is
cut. `Text cut` is a line of its own cut that way (the detail of an approval under its action); in a table's stacked
rows it wraps instead. A touch screen has no pointer to rest, so it gets no tooltip. A field is covered too: an empty `Input`'s
placeholder and a `Select`'s chosen option are measured with the field's own font (the browser clips them without
an ellipsis the page can ask about; a select's arrow is allowed 24px). An `Input` draws the ellipsis itself
(`text-overflow: ellipsis`), so its cut text never ends in half a glyph. A text cut after some lines (`Meta clamp`) is
covered the same way. `Clamp` has its own "show more" and no tooltip.
