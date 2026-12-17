"use strict";
/* Continuous-reader hotfix: never load a previous Surah while the reader is moving forward.
   The old condition used only recent user activity, not scroll direction. In a long continuous
   session this could prepend Surahs 77, 76, 75… while the reader was moving down through Para 30. */
let qtsFlowLastY = scrollY;
let qtsFlowUpAt = 0;
addEventListener("scroll", () => {
  const y = scrollY, dy = y - qtsFlowLastY;
  if (dy < -1) qtsFlowUpAt = Date.now();
  else if (dy > 1) qtsFlowUpAt = 0;
  qtsFlowLastY = y;
}, { passive: true, capture: true });

flowCheck = function(){
  if (LV.view !== "read" || !CUR || !$("#main .sblk")) return;
  const blks = [...document.querySelectorAll("#main .sblk")];
  const line = ($(".bar").getBoundingClientRect().bottom || 60) + 30;
  const here = blks.find(b => { const r = b.getBoundingClientRect(); return r.top <= line && r.bottom > line; });
  if (here && +here.dataset.s !== CUR.n) activate(+here.dataset.s);
  const first = blks[0], last = blks[blks.length - 1];
  if (last.getBoundingClientRect().bottom < innerHeight * 2.5 && +last.dataset.s < 114) {
    addBlock(+last.dataset.s + 1, "end");
  } else if (
    first.getBoundingClientRect().top > -innerHeight &&
    +first.dataset.s > 1 &&
    qtsFlowUpAt &&
    Date.now() - qtsFlowUpAt < 1500
  ) {
    qtsFlowUpAt = 0;
    addBlock(+first.dataset.s - 1, "start");
  }
};
