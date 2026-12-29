// Tailwind utilities migrated from styles/_home.scss and
// styles/_editor.scss (SCSS -> Tailwind batch 2: home + editor).
//
// The semantic class names stay as hooks: later partials
// (_pages/_additions/_glass-layers/_motion-*) still override these
// surfaces, and unlayered SCSS outranks layered utilities, so those
// overrides keep winning exactly as they did over the old partials.
// Utilities marked `!` are the ones that originally beat the earlier
// _tokens/_shell partials (badge tones, home tag cloud/badges,
// home index cards, alias chips, cover/page-action buttons); where a
// later partial also overrides such a property at a breakpoint, the
// breakpoint value is repeated as a `max-[...]:...!` utility so the
// computed style is unchanged until that partial migrates too.
//
// Font sizes are arbitrary px values, never named text-* sizes:
// those also set line-height, which the SCSS left inherited.
//
// Shared by the real surfaces and their mirrors (LoadingSkeleton,
// NoteLoadingPreview) so the two cannot drift apart.

// ---------------------------------------------------------------- home

export const homeClass =
  "home mx-auto max-w-[1060px] pt-11 pr-7 pb-[72px] pl-7 " +
  "max-[1279px]:pt-9 max-[1279px]:pr-6 max-[1279px]:pb-16 max-[1279px]:pl-6 " +
  "max-[767px]:pt-[26px] max-[767px]:pr-[max(18px,env(safe-area-inset-right,0px))] max-[767px]:pb-12 max-[767px]:pl-[max(18px,env(safe-area-inset-left,0px))] " +
  "max-[430px]:pr-[max(16px,env(safe-area-inset-right,0px))] max-[430px]:pl-[max(16px,env(safe-area-inset-left,0px))]";

export const greetClass =
  "greet m-0 text-[32px] font-[750] tracking-[-0.015em] max-[767px]:text-[26px]";

export const subClass =
  "sub mt-2 mr-0 mb-[26px] ml-0 text-[15.5px] text-[var(--muted-foreground)] " +
  "max-[767px]:mb-5 max-[767px]:text-[15px]";

export const statGridClass =
  "stat-grid mb-[30px] grid grid-cols-4 gap-3 [&>*]:min-w-0 " +
  "max-[767px]:mb-6 max-[767px]:grid-cols-2 max-[767px]:gap-2.5";

export const statCardClass =
  "stat-card relative h-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] px-[17px] py-[15px] shadow-[var(--shadow-sm)] " +
  "max-[767px]:px-[14px] max-[767px]:py-[13px]";

export const statDeltaClass =
  "stat-delta absolute top-[13px] right-[13px] " +
  "max-[767px]:static max-[767px]:mt-[7px] max-[767px]:inline-flex";

// Badge tones that lived in _home/_editor (green/amber stay in _shell).
export const badgeTealClass =
  "teal bg-[rgba(14,165,183,0.13)]! text-[#0b7d8c]! dark:text-[#45c4d6]!";
export const badgeVioletClass =
  "violet bg-[rgba(124,92,255,0.13)]! text-[#6a4ae0]! dark:text-[#b3a1ff]!";

export const statNumClass =
  "stat-num text-[27px] leading-[1.15] font-[750] tracking-[-0.02em] tabular-nums " +
  "max-[767px]:text-[24px] max-[430px]:text-[22px]";

export const statLabelClass =
  "stat-label mt-0.5 flex items-center gap-[5px] text-[12.5px] text-[var(--muted-foreground)]";

export const homeColsClass =
  "home-cols grid grid-cols-[minmax(0,1fr)_300px] items-start gap-[26px] [&>*]:min-w-0 " +
  "max-[1279px]:grid-cols-[minmax(0,1fr)_280px] max-[1024px]:grid-cols-[minmax(0,1fr)]";

export const secHClass =
  "sec-h mt-0 mr-0 mb-[13px] ml-0 flex items-center gap-2 text-[15px] font-[650]";

// .sec-h .btn beat _shell .btn-xs on font-size.
export const secHBtnClass = "text-[13px]! text-[var(--muted-foreground)]!";

// .home .tag-cloud / .tag-badge beat _shell; the max-767 padding
// repeats _motion-details' touch-target rule for button badges.
export const homeTagCloudClass = "tag-cloud gap-[5px]! p-0!";
export const homeTagBadgeClass =
  "text-[13px]! px-[11px]! py-[5px]! max-[767px]:px-3! max-[767px]:py-0!";
export const tagCountClass =
  "t-cnt [font-size:inherit]! text-inherit! opacity-60 tabular-nums";

export const cardGridClass =
  "card-grid grid grid-cols-[repeat(auto-fill,minmax(225px,1fr))] gap-3 [&>*]:min-w-0 " +
  "max-[1024px]:grid-cols-[repeat(auto-fill,minmax(238px,1fr))] max-[767px]:grid-cols-[minmax(0,1fr)]";

export const recentMagicCardClass =
  "recent-magic-card h-full shadow-[var(--shadow-sm)] " +
  "[transition:box-shadow_0.22s,transform_0.2s_var(--ease-out,ease)] " +
  "hover:-translate-y-0.5 hover:shadow-[var(--shadow-md)] active:scale-[0.99] [&>div:last-child]:h-full";

export const magicCardClass =
  "magic-card flex h-full w-full min-w-0 flex-col items-start p-4 text-left";

export const mcIconClass = "mc-icon mb-[11px] text-[26px] leading-none";
export const mcTitleClass =
  "mc-title mb-[5px] max-w-full text-[15px] leading-[1.35] font-[650] [overflow-wrap:anywhere]";
export const mcExcerptClass =
  "mc-excerpt line-clamp-2 min-h-[2.6em] text-[13px] leading-[1.6] text-[var(--muted-foreground)] [overflow-wrap:anywhere] max-[767px]:min-h-0";
export const mcAliasClass =
  "mc-alias mt-1.5 max-w-full truncate text-[12px] text-[var(--muted-foreground)]";
export const mcMetaClass =
  "mc-meta mt-auto flex w-full items-center gap-1.5 pt-3 text-[12px] text-[var(--muted-foreground)]";
export const mcTimeClass = "mc-time ml-auto text-[12px] text-[var(--muted-foreground)]";

export const favListClass = "fav-list flex flex-col gap-2";
// _home .fav-item also styled the sidebar favorite rows (border/bg);
// _additions .fav-item still overrides align/gap/padding/radius/
// font-size in both places, as it did over _home.
export const favItemClass =
  "fav-item flex items-start gap-2.5 rounded-[11px] border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 text-left text-[13px] leading-[1.5] hover:bg-[var(--sidebar-hover)]";
export const favIconClass =
  "f-ic grid size-7 flex-none place-items-center rounded-lg bg-[var(--secondary)] text-[15px] text-[var(--secondary-foreground)]";
export const favTitleClass = "f-title font-semibold";
export const favTimeClass = "f-t text-[12px] text-[var(--muted-foreground)]";

// .home .index-card beat _shell .index-card on margin/radius/padding.
// The design's inline margin-top on the two rail cards (16px / 12px)
// is kept so they don't sit flush against the favorites list.
const homeIndexCardBase =
  "index-card mx-0! mb-0! rounded-[10px]! px-[11px]! py-[9px]!";
export const homeIndexCardClass =
  `${homeIndexCardBase} mt-4! home-index-card`;
export const homeHealthCardClass =
  `${homeIndexCardBase} mt-3! health-card home-health-card cursor-pointer`;

export const homeIndexRowClass =
  "row flex items-center gap-1.5 text-[12.5px]";
export const healthRowClass = `${homeIndexRowClass} justify-between`;
export const healthCardSubClass =
  "health-card-sub mt-px text-[12px] leading-[1.6] text-[var(--muted-foreground)]";
export const healthCardDetailClass =
  "health-card-detail text-[12px] leading-[1.6] text-[var(--muted-foreground)]";

const emptyStateDescendants =
  "[&_h3]:mt-0 [&_h3]:mr-0 [&_h3]:mb-[5px] [&_h3]:ml-0 [&_h3]:text-[16px] [&_h3]:text-[var(--foreground)] " +
  "[&_p]:m-0 [&_p]:text-[13px] [&_p]:leading-[1.65] [&_p]:text-[var(--muted-foreground)]";
export const emptyStateClass =
  "empty-state mx-auto my-[30px] max-w-[560px] rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--muted)] px-[22px] py-9 text-center " +
  emptyStateDescendants;
export const emptyStateSmallClass =
  "empty-state small mx-auto my-[18px] max-w-[560px] rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--muted)] px-[18px] py-[26px] text-center " +
  emptyStateDescendants;
export const emptyStateHomeClass =
  "empty-state m-0 max-w-none rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--muted)] px-[22px] py-[42px] text-center text-[var(--muted-foreground)] " +
  emptyStateDescendants;
export const emptyIconClass = "empty-icon mb-[9px] text-[34px]";
export const emptyActionsClass =
  "empty-actions mt-4 flex flex-wrap justify-center gap-2";

// -------------------------------------------------------------- editor

export const editorViewClass = "editor-view relative flex h-full flex-col";

// _glass-layers (glass bg/blur) and _motion-foundations (phone
// in-flow row) still override this, as they did over _editor.
export const pageActionsClass =
  "page-actions absolute top-2 right-[14px] z-40 flex items-center gap-0.5 rounded-[9px] border border-[var(--border)] " +
  "bg-[color-mix(in_srgb,var(--card)_88%,transparent)] p-[3px] opacity-0 shadow-[var(--shadow-sm)] backdrop-blur-[6px] " +
  "transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100";
// .page-actions .btn.active beat _shell .btn-ghost.active.
export const pageActionActiveClass = "active bg-[var(--sidebar-active)]!";

export const editorScrollClass =
  "editor-scroll flex-1 overflow-x-hidden overflow-y-auto";

// group/page drives the cover-add reveal (.editor-page:hover .cover-add).
export const editorPageClass =
  "editor-page group/page mx-auto px-6 pt-0 pb-[72px] [font-family:var(--editor-font-family)] " +
  "text-[length:var(--editor-font)] leading-[var(--editor-line-height)]";

// group/cover drives the cover-actions reveal (.cover:hover ...).
export const coverClass =
  "cover group/cover relative h-[148px] w-full overflow-hidden " +
  "[background:radial-gradient(560px_220px_at_18%_-40%,var(--cover-a),transparent_65%),radial-gradient(520px_240px_at_82%_-50%,var(--cover-b),transparent_65%),radial-gradient(420px_200px_at_55%_130%,var(--cover-c),transparent_65%),var(--muted)]";
export const coverImgClass = "block h-full w-full object-cover";

export const coverActionsClass =
  "cover-actions absolute right-4 bottom-3 z-[3] flex gap-1.5 opacity-0 transition-opacity duration-[180ms] " +
  "group-hover/cover:opacity-100 group-focus-within/cover:opacity-100 [@media(hover:none)]:opacity-100";
// .cover-actions .btn beat _shell .btn-xs; max-767 repeats
// _motion-foundations' phone sizing.
export const coverActionBtnClass =
  "h-7! border! border-[var(--border)]! bg-[color-mix(in_srgb,var(--card)_88%,transparent)]! text-[12.5px]! backdrop-blur-[6px]! " +
  "max-[767px]:h-8! max-[767px]:px-[9px]! max-[767px]:py-0! max-[767px]:text-[12px]!";

export const coverAddWrapClass = "cover-add-wrap group/addwrap relative mt-[18px]";
export const coverAddClass =
  "cover-add text-[var(--muted-foreground)] opacity-0 transition-opacity duration-150 " +
  "group-hover/page:opacity-100 group-focus-within/addwrap:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

// Rendered through AnchoredPortal (.floating-portal in
// _glass-layers owns position/z-index/glass in practice).
export const coverEditClass =
  "cover-edit absolute top-[calc(100%+6px)] left-0 z-[45] w-[min(360px,calc(100vw-32px))] rounded-[11px] " +
  "border border-[var(--border-strong)] bg-[var(--popover)] p-2.5 text-[var(--popover-foreground)] shadow-[var(--shadow-lg)]";
export const coverEditInputClass =
  "cover-edit-input h-[34px] w-full rounded-lg border border-[var(--border-strong)] bg-[var(--card)] px-2.5 py-0 " +
  "text-[13px] text-[var(--foreground)] outline-none focus:border-[var(--link)] focus:shadow-[0_0_0_3px_var(--ring)]";
export const coverEditListClass =
  "cover-edit-list mt-2 flex max-h-[168px] flex-col gap-px overflow-y-auto";
export const coverEditItemClass =
  "cover-edit-item truncate rounded-md px-[7px] py-[5px] text-left text-[12px] text-[var(--muted-foreground)] " +
  "hover:bg-[var(--sidebar-hover)] hover:text-[var(--foreground)]";
export const coverEditActionsClass =
  "cover-edit-actions mt-2.5 flex justify-end gap-1.5";

export const editorHeadClass = "editor-head mb-1.5";

export const pageIconClass =
  "page-icon relative z-[4] mt-[30px] grid size-[76px] place-items-center rounded-2xl border border-[var(--border)] " +
  "bg-[var(--card)] shadow-[var(--shadow-md)] transition-transform duration-[180ms] hover:-translate-y-0.5 hover:-rotate-2";
export const pageIconHasCoverClass = "-mt-[38px]";
export const pageIconInputClass =
  "page-icon-input h-full w-full rounded-2xl border-0 bg-transparent p-0 text-center text-[44px] leading-none outline-none";

export const titleInputClass =
  "title-input mt-[18px] mr-0 mb-1.5 ml-0 block w-full resize-none overflow-hidden border-0 bg-transparent p-0 " +
  "text-[38px] leading-[1.18] font-[750] tracking-[-0.015em] outline-none [word-break:break-word] " +
  "placeholder:text-[var(--muted-foreground)] placeholder:opacity-55";

// _motion-foundations turns this into a flex row on phones.
export const propsToggleClass = "props-toggle hidden";

// fieldset.props in _motion-details zeroes the margin in practice.
export const propsClass = "props mt-2.5 mr-0 mb-1.5 ml-0 text-[13.5px]";

export const propRowClass =
  "prop-row -mx-1.5 grid min-h-8 grid-cols-[148px_1fr] items-center gap-2 rounded-md px-1.5 py-1 hover:bg-[var(--sidebar-hover)]";
export const propLabelClass =
  "prop-label flex items-center gap-[7px] text-[13.5px] text-[var(--muted-foreground)] [&_svg]:flex-none [&_svg]:opacity-75";
export const propValuesClass =
  "prop-values flex min-w-0 flex-wrap items-center gap-1.5";
export const propEmptyClass =
  "prop-empty text-[12.5px] text-[var(--muted-foreground)]";
export const propTimeClass = "prop-time text-[var(--muted-foreground)]";

// .tag-chip button / .tag-chip .alias-copy, applied directly.
export const tagChipRemoveClass =
  "ml-0.5 inline-flex text-[var(--muted-foreground)] hover:text-[var(--destructive)]";
export const aliasCopyClass =
  "alias-copy ml-0 text-inherit hover:text-inherit";
// .alias-chip beat _shell .tag-chip on bg/border/color.
// [border-style:...] because twMerge drops border-dashed! next to
// the important border-color utility.
export const aliasChipClass =
  "alias-chip cursor-pointer border! [border-style:dashed]! border-[var(--border-strong)]! bg-transparent! text-[var(--foreground)]! " +
  "hover:border-[var(--brand1)]! hover:bg-[color-mix(in_srgb,var(--brand1)_8%,transparent)]!";

// Compose with cn(): prop-add came later in _editor and wins the
// overlaps (border, min-width, font-size, padding).
export const propInputClass =
  "prop-input min-w-[90px] border-0 bg-transparent px-[3px] py-0.5 text-[13px] outline-none";
export const propAddClass =
  "prop-add w-[104px] min-w-0 rounded-[999px] border border-dashed border-[var(--border-strong)] bg-transparent px-[9px] py-[3px] " +
  "text-[12.5px] leading-[1.2] text-[var(--muted-foreground)] placeholder:text-[var(--muted-foreground)] " +
  "hover:bg-[var(--sidebar-hover)] hover:text-[var(--foreground)] " +
  "focus:w-[150px] focus:border-[var(--link)] focus:bg-[var(--card)] focus:text-[var(--foreground)] focus:shadow-[0_0_0_3px_var(--ring)]";

export const propsSepClass =
  "props-sep mt-3 mr-0 mb-1 ml-0 h-px bg-[var(--border)]";

// tiptap.css (.tiptap-doc .wikilink / .mica-tag) still overrides
// color/underline in the document, as it did over _editor.
export const wikilinkClass =
  "wikilink cursor-pointer rounded-[2px] border-0 bg-transparent p-0 text-[var(--link)] no-underline " +
  "underline-offset-[3px] transition-colors duration-[130ms] [font:inherit] " +
  "hover:underline hover:decoration-[color-mix(in_srgb,var(--link)_65%,transparent)]";
export const wikilinkUnresolvedClass =
  "unresolved text-[var(--muted-foreground)] underline decoration-dashed decoration-[var(--border-strong)] " +
  "hover:text-[var(--link)] hover:decoration-[var(--link)]";

export const inlineTagClass =
  "inline-tag cursor-pointer rounded-[999px] border border-[var(--border)] bg-[var(--secondary)] px-[7px] py-0 " +
  "text-[0.92em] font-medium whitespace-nowrap text-[var(--muted-foreground)] " +
  "transition-[background,color,border-color] duration-[130ms] " +
  "hover:border-[var(--border-strong)] hover:bg-[var(--sidebar-active)] hover:text-[var(--foreground)]";

export const sourceEditorClass =
  "source-editor min-h-[460px] w-full resize-y rounded-[9px] border border-[var(--border)] bg-[var(--code-bg)] " +
  "px-[14px] py-3 text-[13.5px] leading-[1.7] outline-none [font-family:var(--mono-font-family)] " +
  "focus:border-[var(--link)] focus:shadow-[0_0_0_3px_var(--ring)]";

export const editorEmptyClass =
  "editor-empty flex h-full flex-col items-center justify-center gap-1 text-center text-[var(--muted-foreground)] " +
  "[&_h2]:m-0 [&_h2]:text-[18px] [&_h2]:text-[var(--foreground)]";
