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
  beside the page and as a row of the top bar on a phone; on a phone its pages are the `BottomBar`, fixed
  at the foot, the current one marked with `aria-current` and its own look; the nine words do not fit 320 or 390 px,
  so it scrolls sideways and opens with the current page in view: four whole items show (three in a window of 360px or less) and the strip comes to rest on an item's edge (scroll snapping), so a label is never cut or crowded against the window's edge; beside the page, in a window too short for the list, the list scrolls inside the rail with a soft edge over its top or foot where there is more, drawn above the items, and keeps the current page in view 20 px (`scroll-padding-block`) from the edge, so the next page peeks out under the strip). `Main` `resetOn` scrolls back
  to the top when the value changes (the route). A page starts with `PageHeader`, then `Panel`s or `Panes`.
- The shell fills the window and the page scrolls inside `Main`, never the window. A page with a list
  beside its content uses `Panes` > `Pane side` (the list, `--pane-side` wide; `side="wide"`, `--pane-side-wide`, for rows that carry more) + `Pane`: each scrolls on
  its own. The parts of a pane's body never shrink to its height: the body scrolls, never a table on its own inside it. `Pane` takes `label`, `bare` (no panel frame), `narrow` (what stands in it keeps `--form-max`, the form's reading width, so no border runs
  past the fields in a wide window), `flow` (a Section form: its panels, the groups, flow side by side in columns of
  `--form-col` or more, as many as fit and never more than it has groups, row by row in the form's order, each at most `--form-max`,
  the panels of a row level at their top and each as tall as its fields, never stretched to the tallest; a part that is no
  panel, the section's description, takes the whole row at the prose measure, and so does a panel whose body is a list of
  cards, `Cards`, which `Panel` marks `fd-panel-cards` itself and which counts as no group), `foot` (stays at the pane's foot: a composer, a
  save bar), `resetOn` (back to the top when it changes), `endOn` (to the end when it changes: a thread; never past the owner's last
  question, which then stands at the top, under the sticky head on a phone, and stays there while the answer streams on)
  and `onSubmit` (the pane is a `<form>`). On a phone the panes stack and the window scrolls; a `foot`
  sticks above the bottom bar.
- `PageHeader` sticks to the top of its scroller and turns compact while the page scrolls (the title keeps its
  size; the note and meta go and the padding tightens; fields keep their rows and wrap inside the head) (a scroll-driven animation; where the browser has none it simply stays full size). A page that would scroll less
  than the shrink (`--head-shrink`) once its head is compact keeps the head full: compacting would take back the room the
  page scrolls in, and the page would rock at its end. `PageHeader` settles it on each scroll of the page's scroller.
  The title and its note take at most `--measure-prose`; the buttons stand right after them, at the same place on
  every page, not at the far edge of a wide window. A `Notice` keeps its action right after its text the same way.
  `tools` is a row under the title that stays with it (filters); `fold` names it, and on a phone it folds
  behind an icon of that name; opened there, they stay where they are and the page scrolls past them (the head sticks again
  once they are shut), so they never cover half of a phone. On a phone a head with a `note` puts the title and its buttons on one line and runs the note under both across the whole width.
  Its buttons are one group in the order the page gives them, at every width: beside the title where all of them fit, else
  together on a row of their own at the right, never one beside the title and the rest under it.
- Layout: `Split` (blocks side by side that wrap; `stretch`), `Column` (blocks under each other),
  `Inline` (small things on one wrapping line: `gap`, `align`, `between`, `nowrap`), `FormGrid` (fields
  in columns), `FormGroups` with `FormGroup` (`title`, `notes`: what the group is and how to fill it, dim sans under the title, before the fields, `actions`: buttons in a row under the fields, `result`: what they said, TestLines under the row, read out; `log`: what a test did, after the result and not read out; `panel`: the group is a panel of its own, its title on the band, for the groups of a form that stands on the page in a `Pane flow`, without `FormGroups`; without it the group is a section of the panel it stands in (an entry's card), its title over a hairline, never a frame in a frame: a form in named groups, each a titled flow of fields that share its rows, with no holes, at most 60rem wide, stacking to one column when its pane is narrow; `FormWide` puts a field on a row of its own; `FormCols` lays fields out in the rows of a group without a title of its own, where one would repeat the panel's, such as the name and slug over a check's script), `ListPicker` (a list that is one choice, such as the sections of Settings: below L of main one select that names the current item instead of the list, above the form, which gets the width), `Toolbar` (filters above a list; `side` is the part over a side pane, exactly as wide), `Actions` (buttons side by side; `fill`: the buttons of each line share its width in equal parts, a link keeps its own, for the decisions of a card, whose row wraps: each asks for `--fill-button` (the longest decision), so as many stand on a line as fit at that width whatever their words, one a line in a phone's card, and every card's decisions break alike), `Scroll` (a height
  limit; `endOn` keeps it at its end as a conversation grows), `SectionHead` (a section's title, note and buttons), `Labeled` (a small heading over what it
  names). `gap` is a step of the spacing scale (1 = 4px … 6 = 24px). `Split`, `Column` and `Row` given
  `onSubmit` are a `<form>`.
- Inside a `Panel`: ruled lines (`Row`, `Table`, `Fold`, `Finding`, `List`, `Empty`, `TestLine`: `ok`, or `running` with `step`, the step a test is on, beside its words or on a line under them where it does not fit; its ok or failed is as wide as "failed" whatever it says and stands on the words' first line, so the words of lines one under another start at one x) and
  padded parts (`Pad`; `pad` on the panel when the whole body is one), in any order. All of them start their text at one
  inset, `--space-5`, the inset of the panel's head: a list item, a row, a table's first and last cell, a padded part, a card's
  head and form.
  `Row` takes
  `column`, `sticky` (the composer of a thread) and `current`. A `Fold` directly in a panel has the panel's
  gutter on its head and body; a `Fold` inside a `Pad` has none (the Pad's is enough), so put no `Pad` in a
  Fold's body; a `Row` in an open Fold's body starts where the fold's other lines start (the body has the inset, the row adds none). A `Fold` in the body of another takes `nested` (indented under the title of the outer one, its own body one step
  further). A Fold's head is one line where it has the room: a long title is cut with an ellipsis, the `meta` is never cut, it breaks between its parts (give it `Parts`); `peek` is a quote of what the fold holds (the start of a message), shown after the meta, dim, while the fold is closed, cut where its line ends. In a fold under 40rem the meta and the peek take lines of their own under the title, starting where the tag starts, so the folds of a list keep one form; `keepMeta` keeps a short meta ("3 attempts") on the title's line at any width: the title gives way instead; `wrap` is for a title that is the row's main text (a scenario's name): it wraps onto more lines instead of being cut. A panel head whose `aside` is icon buttons inside `Actions` keeps them on the title line: the `meta` gives way (wraps).
- Scripts and numbers (`editor.tsx`, `metrics.tsx`, imported from `kit/editor` and `kit/metrics`, not from the kit's index, so CodeMirror and recharts load only with the pages that show them): `CodeEditor` (a CodeMirror 6 editor: line numbers, the language read from the shebang line by `scriptLanguage`, python and shell highlighted, anything else plain; `label` is its accessible name, `readOnly` shows a script that cannot be changed, `minHeight` and `maxHeight` are CSS lengths; `grow` lets it take the height its column leaves free where the column has some to spare (the Workbench's script from XXL, beside the settings), at least `minHeight`, a longer script scrolling inside it; it is coloured by the tokens, so dark and light need no second theme), `DiffView` (two versions of a script side by side with the changes marked, the old one at the left; in a box narrower than two whole lines of code (twice `--measure-prose`, 92rem) one column instead: the new script with each removed part over the lines that replaced it, long lines wrapped; read-only; `labels` name the two sides, the second one names the one column), `MetricChart` (one number of a check over time: a time axis, the warn and crit limits as dashed lines in their tones, the scale from `min` to `max` when given, the unit in the title and on the scale; the key under it is HTML) and `metricText` (a value with its unit: `91%`, `0.35 s`). Charts need a place of known size: they stand in an `Overview`, each in a `Pad`, so they keep the panel's inset and stand side by side where they fit (the numbers of a check, the hardware charts of a benchmark).
- Controls: `Button` (`primary`, `warn` for what changes the server, `danger` for what deletes,
  `link`; `icon` puts an icon before the word; `cut`: the word may end in an ellipsis where its line is shorter, for a long name as a link), `LinkButton` (also `icon`), `IconButton` (an icon alone:
  `label` is its accessible name and its hint, `hint` a longer one, `count` a number beside the icon,
  `small` for repeated actions in rows, `variant`, `type`), `IconLink` (the same as a link: it goes
  somewhere or downloads a file), `Switch`, `Checkbox` (`some` = partly selected; `CheckboxBlank` keeps its
  room), `Radio` (one of several; the group shares `name`), `Field` with `Input` / `Textarea` / `Select` / `Segmented` (as wide as its options while they fit one row, wrapping
  in its place below that), `Joined` (an input with its button
  attached; the input keeps the room of its placeholder, and where the line has less the button goes under it), `FieldValue` (a value that cannot be changed here), `Chip` (a chosen thing with
  "remove"), `Tabs`, `Dialog` (drawn as a panel: its title on a head band; its buttons in `DialogActions`, the
  one foot row of every dialog: right-aligned, the safe answer first and the main action last, an action apart
  from the answer such as delete in `start`, at the row's start), `Confirm` (a yes/no question before something that cannot be undone;
  `variant` colours the yes button), `Picker` (a dialog that lists groups of things to choose one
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
  while the two do not fit on a line (the strip's 24rem), the counters then sharing the whole line; in a band of 80rem or
  more the strip stops at the prose measure, and a panel that holds the band stops at 95rem (a wide records table). In a `Hero` the
  counters stand beside the text while both fit, and fill the line under it once they wrap.
- Data: `Schedule` and `Lane` (time as cells: a run is a filled cell in its tone, a planned run a hollow cell with a solid
  outline in the text colour, never dashed, which is the look of what cannot be used; the outline is 2px on cells about 9 px wide or
  more and 1px on a narrower strip, so the hollow still reads as one on a phone), `Meter` (an amount out of a maximum shared by the list;
  `fluid`), `Gauge` (one reading now with its label and value, for `Rail` `meters`), `Bar` (a span on a
  shared axis: queued, first part, rest), `Axis`, `Chart` (in `metrics.tsx`: a line chart of readings over time, drawn with recharts: `points` in seconds from the start, one `lines` entry per line with its `tone`, `unit` appended to the numbers, `max` a known ceiling such as 100 for a percentage, `digits`; hover, focus or touch shows the values at that moment; the key under it is plain HTML), `Cells`, `Code`
  (`maxHeight` scrolls inside), `Tail` (`lines`: a window onto the end of a text still being written; no scrollbar, no scrolling, fades out at its edges), `Command` (`action`: its icon buttons in a column of their own at the frame's top right corner; the command keeps its lines and scrolls sideways where one is longer than the frame, its comment wraps; `wrap`: every line wraps, for output), `KeyValue` (keys beside their values; where the list itself is narrower than 26rem, whatever the page around it, each key stands over its value instead: the list sits in a box of its own that its query asks), and `Table` with `Tr` and `Td`: `head` names the
  columns, `stack` turns each row into a block of labelled cells where the table is narrower than
  640px (a stacked row keeps the panel's edge: its cells start where the panel's title and pad start; every stacked row is a grid of equal tracks from 8rem up, so a cell starts at the same place in every row under it, a cell that is a line of text (`fill`, `wrap`, `cut`) takes a line of its own, the cell of a column with `line` takes two tracks (what one track would break into many short lines: a job's name with the lines under it, a schedule that names a summary; on a phone two tracks are the whole line, where the row has more the cells beside it keep theirs; a row too narrow for two tracks, under 19.75rem, stands every cell on its own line), and a cell with a control (a select, an input: as wide as its longest choice, never wider than the line) or a folded description (`Clamp`), and the row's buttons, a last column with no name, stand at the end of the row; otherwise it scrolls sideways inside itself, in a panel with a soft edge at each side that has more), `stickyHead` keeps the column names at the top of
  the pane that scrolls (use it with `stack`), `fit` makes it as wide as its columns instead of its place (a comparison: the
  names of its rows stay beside their values on a wide screen; its cells start at the row's top, so the first lines of the
  runs side by side stand on one line however many lines each takes; in a `Pane fit` every table of the pane takes the width
  of the widest).
- `Parts` joins the parts of one line with dots ("ran 5m ago · next in 3h", inside a `Meta` or a `Text`): the line breaks only
  between parts and the dot ends the part before it, so no line starts with a dot or ends in a part's first word. Every
  dot-joined line of the app is one (the rail's version and live state, a run's times, a call's purpose). Where only text
  goes (an attribute, a label, code), `partsText(...)` joins the parts the same way: the dot glued to the part before it by
  a no-break space; no page joins with " · " itself.
- Content: `List` and `ListItem` (a link, or with `onClick` alone a button that says `expanded`;
  `icon` puts an icon before the title, `action` is a control of its own beside the row), `Finding` (its button stands beside its status and title; its text and evidence under them take the whole width, so the evidence ends where the pane's other blocks end), `Message` (`typed`, `says`, `running`,
  `wide`), `Approval` (`decided`, `actions`), `Card` in `Cards` (one form among repeated ones: closed
  by default showing `title`, `status`, `meta` (cut with an ellipsis where it does not fit; `keepMeta` puts it on the line under the title at every width, wrapped, for counts and the like) and `aside` (its buttons, at the end of the title's line at every width); the status and the meta stand beside the title where they fit whole, else on the line under it where the title's text starts, and in a card under 40rem (and with `keepMeta`) always under it, so the cards of a list have one form, that line then taking the head's whole width, under the buttons too; `reveal` opens it, for one just
  added or one with an error; `open` with `onOpenChange` lets the page hold the open state (a card that is also
  controlled by a filter or an expand-all button; `onOpenChange` is also called for an uncontrolled card); `flush`
  takes the padding and gap off the body so a `Table` runs edge to edge; `focus` opens it and scrolls it into view, the card a link points at: on a phone,
  where the page head stays at the top of the page, it comes to rest below the head, as tall as it is compact
  with one row of title and buttons; `below` shows under it, open or closed; a card narrower than 480px keeps its buttons on the title's line and puts the `meta` under it), `Composer` (the message box with
  its send or stop button at the right end of a toolbar row under the text; grows to about twelve lines, then scrolls with a fade and shows an expand/collapse icon; `leading` for buttons on the left of that row, `above` for what stands over the text: attachment chips, a reason they are refused), `AttachmentChip` (a file as a chip: picture or file icon, name cut with the tooltip, size and lines; `href` opens it in a new tab, `onRemove` adds a remove button, `error` marks it refused), `AttachmentImage` (an image shown as itself with name and size), `AttachmentRow` (them side by side, wrapping), `DropOverlay` (and `Pane`'s `drop`: react-dropzone's root props plus the over state; files dragged over the pane show the overlay), `Fold`, `Notice` (`tone`), `Empty`, `Hero` (`compact`: one of several side by side, e.g. a card per summary), `Prose`
  (Markdown already made safe HTML), `Clamp` (three lines, then "show more").
- Markup made outside React (Markdown in `Prose`) uses `commandHtml`, `iconButtonHtml` and
  `setIconButton` to write the same command block and icon buttons; `Prose` fills in their icons and hints.
- Words: `Text` (`kind="data"` or `"label"`, `dim`, `tone`, `wrap`, `nowrap`, `keep`, `whole`, `block`), `Meta` (`clamp`: a text a
  machine wrote, such as the first line of a run in a row of the jobs, in at most three lines, the whole text the tooltip of
  cut text; whole in a table's stacked rows),
  `Heading`, `TitleLink`, `ErrorText`, `EntityLink`.

`EntityLink` is how one thing names another: an approval's source chat, a run's job, a call's chat, a tool's
server. It is a link with the icon of what it names (`kind`: chat, job, summary, run, approval, proposal, call, server,
model, worker) and opens that thing where it already lives (`href`). Every place that names another entity uses
it, so such links look and act the same; a name that is not a thing of its own (the owner, a timeout) stays
plain text. A link is one line: a name wider than its room is cut and gets the tooltip of cut text (the name of a job or summary has any length and wraps instead, its icon staying at the first line); `mono` is for ids. `EntityList` puts several in one line of text ("a, b, c") and keeps each comma with its link, so a line never starts with one; `lead` is a word before them ("in") that stays on the first link's line. `EntityTail` is a link with text after it ("server · tool") as one unit: the line never breaks between them, and when the unit is too wide the link is cut and the text stays whole.

A chosen thing looks the same everywhere: the raised ground in a one-pixel lime frame (a selected
`ListItem`, a `Row current`, a `Tr selected`).

## Layout system

Every screen uses the room the window gives it the same way. The canvas it comes from, with the five templates
drawn at each width: https://claude.ai/artifact/X6fZVgdixGV3BUMhPntdV5

**Width classes.** A layout asks how wide `Main` is (a container query on `.fd-main`, named `fd-main`), not
the window: main is the window less the rail (212px) and the padding (56px).

| class | main is | what changes |
|---|---|---|
| S | under 640px | one column; the phone's bottom bar; tables stack |
| M | 640 to 1023px | one column; sections become a select |
| L | 1024 to 1439px | a list or a table beside its detail |
| XL | 1440 to 2239px | a lead column and an assist column side by side |
| XXL | 2240px and up | a third column (the Workbench's settings) |

**Measures** (tokens in `tokens.css`): nothing grows past what reads well.

| token | | for |
|---|---|---|
| `--measure-prose` | 46rem | a line of prose, a message, the reading column of a thread |
| `--measure-control` | 26rem | one control (input, select) |
| `--measure-number` | 10rem | a number field |
| `--form-max` | 60rem | a form, and each group panel of a flowing form |
| `--form-col` | 40rem | the narrowest column of a flowing form (`Pane flow`): a group whose fields are still rows (36rem) with its padding |
| `--label-col` | 15rem | the label column of a form row: the longest label of the app on one line |
| `--assist-min`, `--assist-max` | 24 to 40rem | an assist column: Write with AI, the detail of a row, a conversation's context |
| `--records-lead` | 54rem | the table of a records page: it stops there and its detail stands beside it |
| `--records-lead-min` | 36rem | the least the table of a records page keeps when its detail takes room beside it (L) |
| `--pane-side`, `--pane-side-wide` | 300px, 440px | a side list |

The kit applies them by itself: a paragraph, a field's help and a key/value list stop at `--measure-prose`; an input
or a select at `--measure-control`, a number at `--measure-number`; a text box at `--measure-prose`, as tall as its text
(three lines at least, 24 at most, then it scrolls). A block of code
(`Code`, a `pre` in `Prose`, a `HostCommand`) fills its place, so blocks one under another end at one edge, and
scrolls sideways past it. No paragraph anywhere ends on one short word alone (`text-wrap-style: pretty` on the whole app). `Column measure="prose"` keeps a column to a line of prose (a conversation inside
a wider column).

**Columns.** `Cols from="m" | "l" | "xl" | "xxl"` holds the columns of a page. From its class up they stand side
by side (`m` is the upper part of M: from 61rem of main, where the narrowest lead, 36rem, and an assist, 24rem, fit side by
side; a form, an editor or a reading pane and its assist use it; a table and its detail wait for `l`, since a table under
640px stacks) and each scrolls on its own; narrower they stand under each other at their own heights and scroll
together (on a phone the page scrolls). A column is a `Pane`, a `Panel` or another `Cols`. The lead column
takes the room (it grows from 40rem); a `Pane assist` (or `Cols assist`) is 24 to 40rem beside it and never narrower:
where both do not fit at their bases, the lead gives the room. `records`
keeps the lead at `--records-lead` so a table's rows read across: the table starts from that measure and its detail
takes the rest; the table gives room only as far as the detail needs its 24rem (down to `--records-lead-min` where the
`Cols` has main's width). A column is as tall as its content, up to the whole height (then its body scrolls): one
with little in it (a short form, a few rows, an assist) is no tall empty frame; only a thread fills the height, its
composer at the foot. A `Pane fit` is as wide as its widest table (a comparison), never wider than its place. An `AssistSlot` in the lead
column, or in the body of a lead `Pane`, marks where the assist column stands while the columns stand under each other
(Write with AI under the test run, before the settings; a model's connection test right after its Connection group);
without one it goes after the lead. A column that lends its parts so is no container meanwhile: its tables ask main about
their room and stack as main does. A `Pane assist="beside"` is shown only while it
stands beside the lead, never under it: for an assist that repeats what the page shows elsewhere (a conversation's
context beside its thread). A `Cols` inside the lead column (the Workbench's
`Cols from="xxl"`) splits it once more from its own class up; then its columns scroll, and its first is the one the
page head follows. `Overview` is a grid of cards, each at least
22rem, as many columns as fit (one to eight); a card never grows across a row on its own. Where the cards take more
than one row the rows are even, each card an even share of its row: 4 cards where 3 fit stand 2 and 2, 5 where 4 fit 3
and 2, so no card stands alone in a last row while the count allows another split. An open `Card` takes the
whole row, so what it holds (the tools of an MCP domain) reads across. `Overview wide` adds a panel that reads across
after the cards (the Dashboard's clock): under them, the cards sharing their row, while its place is narrower than 85rem
(a card, the gap and a lane of the clock on one line); from there beside them, the cards a column of a quarter of the
place. A `Column` in `Cols` is the place its tables and an `Overview wide` ask about, not main. Where an assist column stands
between the parts of the lead, the keyboard still goes through the whole lead first, then the assist (the order of the
page's source: `reading-flow` cannot reorder parts that a pane lends to the columns).

**Page width.** The head, its notices and the body are one block, as wide as the page's columns can be: a records page
`--records-lead` (with its detail + 1rem + `--assist-max`; `records="wide"` that much always), a form (`Pane narrow`)
`--form-max` (with its assist + 1rem + `--assist-max`), a flow form (`Pane flow`) one `--form-max` column per group (with
the side list beside it; one column while two `--form-col` do not fit; its assist + 1rem + `--assist-max` from XL, one
more column from XXL, where the assist is a cell of the form's grid), a comparison (`Pane fit`) as wide as its tables. Wider main leaves the room at the right, and the head's actions
stand at the block's right edge, over what they act on. A page whose columns grow with the window (Workbench,
Overview, Thread) has no such width. On a phone a head with a line over its title (a back link, its meta) puts that line
on a row of its own, the title and the main button on the next.

**Five templates.** Every page is one of them.

- *Workbench* (New check, a script and its test run): the editor leads; Write with AI is the assist column from
  61rem of main (`Cols from="m"`, a 1280px window), under the test run below that. From XXL the settings, charts and runs take a column of their
  own beside the script (`Cols from="xxl"` inside the lead).
- *Section form* (Settings, a job's form, a check's parameters): a side list of sections (`Panes` > `Pane side`; a
  select below L of main, above the form), the form at most `--form-max`. In Settings the section's description is the
  form's first line (so the section's head is one band at every section, whatever its description's length) and its
  groups are panels of their own that flow side by side where the room holds two or more (`Pane flow`, `FormGroup
  panel`); the groups inside an entry's card (an MCP server, a Telegram bot) stay sections of the card, titles over a
  hairline; the test of a connection (a model's, the judge's, the Telegram bot's:
  `useConnectionTest`) is an assist column where there is room, under its Connection group below that (the bot's fields
  are the Outputs form's own groups, Telegram and Messages, its test under the Telegram group, and what the bot is the
  section's line over the form, never a note inside a group); an MCP server's
  tests stay in its card, at the foot of its Connection group, since a page of servers has no one assist. Every
  form has one pattern, asked of its own width (`FormCols`, container `fd-fields`): under 36rem the label stands over
  the control and the help under it; from 36rem each field is a row, label (`--label-col`, 15rem: the longest label on one line, and the space after it, `--space-5`, is part of the label's column, so a control and a `FormWide` one under it start and end alike) | control (`--measure-control`),
  the help under the control. The help stays under its control at every width, never in a column of its own. A field of
  `FormWide` (a text box, a list) and a group of buttons take the whole row after the label. `Field over` keeps its
  label over the control at every width, for a label that is data longer than the label column (a backend's address),
  and for fields side by side on one line (an entry of a short list in a form), which share the line from a number's
  measure up (`flex="1 1 var(--measure-number)"`), a secret's field from a control's (`--measure-control`: its input
  keeps the room of its placeholder and its clear button stays beside it). The entry's fields share a box of their own
  from a control's measure up and its remove button (`IconButton toEnd`) ends the line; where the fields need the whole
  width (a phone) the button stands under them, at the line's end.
  `FormGrid` (a few short fields side by side, in a dialog) keeps its own grid.
- *Thread* (Chat): one reading column of `--measure-prose` in the middle of its pane, the composer under it at
  the same width. Every message starts at the column's start, so a question and its answer read down one edge; yours is
  the framed one (at most 85% of the column), its name a chip like the assistant's.
  The thread is the first column of `Cols from="xl"`, its context a `Pane assist="beside"`; the thread fills the
  height in every width class, its body scrolls (the page head follows it) and the composer stays at its foot.
  Side by side the thread takes its reading column first and the context what is left: the context stands beside it
  only while the columns hold both at their measures (73.625rem: the column, its padding and frame, the gap, 24rem),
  so the thread never reads narrower than its measure to make room for it. Where the room is the page's own (a 1280px
  window: the conversations list and the thread), the thread takes what is left: the measure is a maximum.
- *Records* (Benchmarks, Approvals, the logs): `Cols records`: the table at most `--records-lead`, the detail of
  the chosen row beside it from L (under it below). A column says its role (`TableColumn` `role`), which gives it
  one width on every table: `time` 8.5rem, `status` 8rem, `source` (a job, a model, a tool) asks for 14rem of room
  and takes its share of spare room besides, `number` `--measure-number`, standing right (its cells are `Td right`);
  any column may ask for a `room` of its own, and for a `share` of a wide table (0.22: 22 % of its width) where that is
  more than its room, so the text column does not leave it at its least width (the name of a job keeps 16rem, and 22 % of a
  wide table, so a summary's name, its maker and its checks stand a line each; a job's schedule keeps 12rem and 18 %, so a
  check that runs with a summary of a short name says "with" and the name on one line from a table of about 1120px; whom
  a job notifies keeps 10rem and 19 %, so its longest choice is one line from a table of about 1450px; an LLM call's tokens and times keep 18 %, so its two times
  share a line where the table is about 1500px wide). The text column takes the rest of the table, which stops at
  `--records-lead`. A table keeps the rooms (and the time's and status's widths) where its place holds the rooms of
  all its columns (`roomsOf`: each column's room, else its least width, else its role's, else 8rem); narrower, every
  column squeezes at once, a name breaking between its words: one step, never a few columns at their room and the rest
  crushed. A column name of parts ("purpose · model") breaks between its parts there. Column names stand at the foot of
  the head row, so a name that breaks keeps the others on its last line. A time is the date above the time
  of day, both `Meta`; a dense table (the app log) shows the time of day alone. A list puts its columns in one order: the switch, the name, the values (a schedule, a setting), the text
  column, the buttons; a log the same: the time, what it is (a purpose and model, a source), its state, its numbers, the
  text last (an LLM call's prompt or answer, a log line's message), so a row's facts stand together and a short text
  leaves the row's end empty; two tables of one list (the checks and the summaries) have the same columns with the same rooms,
  so their columns stand under each other; a job's last result is one line, its state and when it ran (two links in one
  `Status`), then the run's first line (`Meta clamp`). The head sticks. A list that never has a detail of a row (the jobs, the
  proposals, whose open card shows two versions of a script side by side; the LLM calls, whose rows open a page of their own;
  the app log, whose rows unfold in place; the MCP tool domains, cards of an `Overview` that each open to a table of tools) is
  `Cols records="wide"`: it takes the room of a table and its detail, `--records-lead` + 1rem +
  `--assist-max`. A short table whose detail is the larger read (the benchmark runs: a
  run's levels, scores and scenarios beside four columns) is `Cols records="short"`: side by side the table starts from
  `--records-lead-min` and the detail from `--assist-max`, so at L the detail is not left at its 24rem beside a table
  that does not need its room; the table never gives room under the width at which it would stack (640px inside its
  pane's frame) while the detail has more than its 24rem, so its rows stay one line each at 1440; from XL both reach
  their measures as in any records page. A comparison (`Table fit`, the
  runs side by side; Benchmarks' compare) is as wide as its columns, not its place, and stops at that room too: every
  column of it has one width (19rem, which holds the longest verdict on one line, at least 11rem; its cells wrap within
  it where the place squeezes it, a row's name between its words, a verdict between its role and its verdict, each
  whole: no cell keeps a line wider than the column), so its tables are equally wide and a run's values stand under each other; its panels stand in a `Pane fit`, as wide as the tables, and so does the page: the head's actions stand over the tables.
- *Overview* (Dashboard, a summary's cards, the hardware charts, the Gallery of examples):
  `Overview`, cards of at least 22rem, as many columns as fit (at most 8), the rows even where there is more than one,
  the cards of a row one height (a closed card's head and a hero's text take the room, its buttons at the foot).
  An open card takes the whole row, up to the
  room of a wide records list (`--records-lead` + 1rem + `--assist-max`), so its tables and text never stretch across an
  ultra-wide window. The Dashboard's findings are an assist column beside the cards and the clock from L, under them
  below; the clock is the `Overview`'s wide panel (`Overview wide`: beside the cards from 85rem of its place, under them
  below); a lane of the clock keeps its note to the prose measure.

**Regions.** A region (a `Panel`, a `Pane`) is set apart by its frame (`--frame`), not by its fill. Its head is a
band (`--band`, `--band-height` 48px) with the title centred on it. Where its `aside` is icon buttons (in `Actions`) they
stay on the title's line: the title and its `meta` share the rest of it, the meta going under the title where the two do
not fit beside each other. The title's line is the band's height whatever wraps under it (a meta, buttons on a phone),
so a head that grows keeps its title where a one-line head has it, level with the title of a head beside it, and the
aside stays on the title's line. A control in a band (a button, a field, a filter) is the small size, 32px, so it keeps
8px clear of the band's rules as the title does. A form group's title is 18px over a hairline.
A panel that stands inside another region is `Panel inset` (a group of a generated form inside another, a command
waiting in a card, the tools of an MCP server in its Tools group): it takes the fill of a control, `--bg`, so it reads as
a well sunk into the region it stands in, the one frame a region may hold, never a second region beside it.
A link's underline stands under the descenders (`text-underline-offset`), so a name's underscores stay visible. A switch
that is off is framed in the dim colour, as its knob is.
An empty region says so in one line inside it, never as a hero. A dialog or a picker dims the page under it with
`--backdrop` (82 % of the page colour), so what is open reads on its own.

## Tones

`ok` = fine or on, `warn` = warning or waiting, `crit` = critical or failed, `info` = info or running,
`off` = nothing to say. Each has a fill (lamps, cells, tags) and a text colour that stays readable in
both themes. Lime is both the brand and OK: when the server is fine the screen is lime.

The hazard stripe (`Hazard`, `hazard=` on `Panel`, `Approval`) is only for things that wait on the
owner: a pending approval, a critical summary.

## Words

Buttons, nav, field labels and status words are lowercase mono: "run summary now", "approve all".
Page titles are written in normal case (the header uppercases them). Proper names keep their case.
## Icons

Icons are Carbon (`@carbon/icons-react`), and only the kit imports them: `icons.tsx` names each one the
kit uses, and pages pass a name (`icon="save"`) to `Icon`, `Button`, `LinkButton`, `IconButton` or `IconLink`. A new
icon is a new name in `icons.tsx`. An action that repeats (in a row, a toolbar, a list) is an icon alone,
with its word as the accessible name and the hint shown on hover or focus. The one main action of a page
is an icon and a word. The pages in the rail and the bottom bar each have an icon, and so does each section of
the settings page (`general`, `model`, `worker`, `storage`, `outputs`; chat, jobs, logs, approvals and mcp
use the icon of the page of that name). No emoji, and no letters or numbers standing in for icons.

## Type

Every `font-size` is in `rem`, never `px`, so one number scales all text: the root font size, 16px in
`tokens.css` and then set from the server setting `general.root_font_size` (`setRootFontSize(px)`, called by
the app once it has loaded the settings and by the settings page after a save). The display styles (the
logo, page titles, counters) are their size in px ÷ 16, so at 16px they are what they always were; the
other styles are their old px size ÷ 14, so body text is 16px. Spacing, widths and paddings stay in `px`.

No text is smaller than 0.875rem (14px): meta lines, labels, ticks and the bottom bar's words included. Help under a
field is sans 0.9375rem (15px, `.help`, `fd-field-help`), not mono, so it reads as a sentence. `Meta` (mono, dim)
is for data about a thing: a time, a size, a count, an id. A sentence that explains (what a part does, what to do
next) is `Text dim`, sans like the help, never `Meta`; a panel's sentence on how to read it is its `note` (under the
head, sans, dim), never its `meta`. Paragraphs, help and the values of a `KeyValue` break with `text-wrap: pretty`, so
their last line is not one short word (only there: it has a cost, so not on every element). A chart's key (`Legend`) is words, so it is sans too; the
label of a block (`Labeled`) has the type of a field's label (mono 0.9375rem, dim), so a label reads the same everywhere.

Text keeps its contrast: every text colour reads at 4.5 : 1 or more on every surface in both schemes, and nothing
that carries words is made see-through. A button or field that cannot be used is drawn plainly (no fill, a dashed
frame) in the dim colour.

## Text that is cut

A text cut by its width (`text-overflow: ellipsis`) shows its whole text in a tooltip when the mouse rests
on it for half a second or the keyboard focus lands on it (Escape, scrolling and clicking close it).
`TrimTips`, mounted once by `Shell`, does this for the whole page: it asks the browser whether the element
under the pointer is really cut, so a part only has to use the ellipsis (`ListItem` titles, `TitleLink
truncate`, `EntityLink`, the title and the peek of a `Fold`, the meta of a `Card`) and a text added later is covered the moment it is
cut. `Text cut` is a line of its own cut that way (the detail of an approval under its action); in a table's stacked
rows it wraps instead. A touch screen has no pointer to rest, so it gets no tooltip. A field is covered too: an empty `Input`'s
placeholder and a `Select`'s chosen option are measured with the field's own font (the browser clips them without
an ellipsis the page can ask about; a select's arrow is allowed 24px). An `Input` draws the ellipsis itself
(`text-overflow: ellipsis`), so its cut text never ends in half a glyph. A text cut after some lines (`Meta clamp`) is
covered the same way. `Clamp` has its own "show more" and no tooltip.
