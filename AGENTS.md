# Building a page

Build it from `packages/ui/src/components/parts` (`@/components/parts`). `#/:parts` shows every part live.

- **Page**: every page starts with it. **Tabs**: go to another place. **Switch**: filter what is on show.
- **Button**: `look="main"` (yellow) once a screen, plain for the rest, `bare` for Cancel and the like.
- **Status**: how a thing stands, said once: needs you, ready, exported, failed; `quiet` when it needs nothing.
- **Row** in `Rows`: clips, runs, exports, files. **Card** in `Cards`: what you know by its picture.
- **Field**: every input, its label always visible. **Progress**: work under way. **Notice**: empty or failed, with a way on.
- Text sizes: `type-small`, `type-body`, `type-lead`, `type-heading`, `type-title` (12, 14, 16, 22, 32 px). The code font is only for times.
- A part that lacks something gets it in `parts/`, never a copy in the page. The editor's timeline keeps its own controls.
- `one-look.test.ts` counts raw buttons, own text sizes and own tabs per file and fails when one grows. After removing some, lower the counts:
  `UPDATE_ONE_LOOK=1 pnpm --filter @homestudio/ui exec vitest run one-look`. Only a special control (the timeline's) or a moved file raises one, by hand in `one-look.json`.
