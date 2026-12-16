/**
 * Runs inside the sheet before Chrome prints it: sets every paragraph with
 * justif at the column measure, checks no line overruns its column, and
 * estimates how the columns will fall across pages so the generator can
 * avoid a nearly blank last page. Results land on window.__sheet.
 */
import { justify } from '/justif/index.js';
import { hyphenateEnUS } from '/justif/hyphenate/en-us.js';

const PAGE_HEIGHT = 1056;

function px(value) {
  return Number.parseFloat(value) || 0;
}

/** Lines that would touch the column rule. Hanging punctuation may ride
 * into the gutter (a closing `."` hangs both marks), but must stay at
 * least a pixel clear of the rule at its centre. */
function findOverflowing(body) {
  const overflowing = [];
  const gap = px(getComputedStyle(document.documentElement).getPropertyValue('--column-gap'));
  const allowance = gap / 2 - 1;
  for (const block of body.querySelectorAll('p, li')) {
    const box = block.getBoundingClientRect();
    for (const seg of block.querySelectorAll('.justif-seg')) {
      const r = seg.getBoundingClientRect();
      if (r.right > box.right + allowance || r.left < box.left - allowance) {
        const over = Math.max(r.right - box.right, box.left - r.left).toFixed(1);
        overflowing.push(`“${seg.textContent.slice(0, 40)}” by ${over}px`);
      }
    }
  }
  return overflowing;
}

/**
 * Walks the single-column screen layout line by line into columns of the
 * printed height — three to a page, the first page shortened by the
 * masthead — honouring the sheet's orphans and widows of two. An estimate
 * of Chrome's own fragmentation, close enough to judge the last page.
 */
function paginate(sheet, body) {
  const style = getComputedStyle(document.documentElement);
  const pageContent = PAGE_HEIGHT - px(style.getPropertyValue('--page-margin-top')) - px(style.getPropertyValue('--page-margin-bottom'));
  const firstColumn = pageContent - (body.getBoundingClientRect().top - sheet.getBoundingClientRect().top);

  const blocks = [];
  const collect = (parent) => {
    for (const el of parent.children) {
      if (el.tagName === 'OL' || el.classList.contains('essay-notes')) {
        if (el.classList.contains('essay-notes')) blocks.push({ gapOnly: px(getComputedStyle(el).marginTop) + 8 });
        collect(el);
        continue;
      }
      const cs = getComputedStyle(el);
      const leading = px(cs.lineHeight);
      const lines = Math.max(1, Math.round(el.getBoundingClientRect().height / leading));
      blocks.push({ gap: px(cs.marginTop), leading, lines, keepWithPrevious: el.classList.contains('essay-signature') });
    }
  };
  collect(body);

  let column = 0;
  let used = 0;
  const capacity = (c) => (c < 3 ? firstColumn : pageContent);
  const usedByColumn = [];
  const nextColumn = () => {
    usedByColumn[column] = used;
    column += 1;
    used = 0;
  };

  for (const block of blocks) {
    if (block.gapOnly) {
      if (used > 0) used += block.gapOnly;
      continue;
    }
    if (used > 0) used += block.gap;
    let remaining = block.lines;
    let first = true;
    while (remaining > 0) {
      const room = Math.floor((capacity(column) - used) / block.leading);
      const minimum = block.keepWithPrevious ? remaining : first ? Math.min(2, remaining) : 1;
      if (room < minimum) {
        nextColumn();
        first = false;
        continue;
      }
      let take = Math.min(room, remaining);
      // Widows: never leave a single line to carry over.
      if (remaining - take === 1 && take > 2) take -= 1;
      used += take * block.leading;
      remaining -= take;
      first = false;
      if (remaining > 0) nextColumn();
    }
  }
  usedByColumn[column] = used;

  const pages = Math.floor(column / 3) + 1;
  const lastPageStart = (pages - 1) * 3;
  const lastPageInk = usedByColumn.slice(lastPageStart).reduce((sum, h) => sum + (h ?? 0), 0);
  const lastPageCapacity = 3 * (pages === 1 ? firstColumn : pageContent);
  return { pages, lastPageFill: lastPageInk / lastPageCapacity };
}

async function run() {
  await document.fonts.ready;
  const sheet = document.querySelector('.sheet');
  const body = sheet.querySelector('.essay-body');
  const paragraphs = body.querySelectorAll(
    ':scope > p:not(.essay-signature), :scope > ol > li'
  );
  const skipped = [];
  const controller = justify(paragraphs, {
    hyphenate: hyphenateEnUS,
    observeResize: false,
    onSkip: (element, reason) => skipped.push(`${reason}: ${element.textContent.slice(0, 40)}`)
  });
  await controller.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  window.__sheet = {
    done: true,
    justified: body.querySelectorAll('[data-justif]').length,
    candidates: paragraphs.length,
    skipped,
    overflowing: findOverflowing(body),
    ...paginate(sheet, body)
  };
}

run().catch((error) => {
  window.__sheet = { done: true, error: String(error), overflowing: [String(error)] };
});
