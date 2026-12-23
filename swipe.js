// swipe.js: drag a song row sideways. for now it only follows the finger and springs back;
// buttons under the row come next

const FOLLOW = 0.9;   // the row moves 90% of the finger's distance: 1:1 felt too fast

// make li's .row draggable sideways. vertical drags stay normal scrolling
export function addSwipe(li) {
  const row = li.querySelector(".row");
  let startX = 0, startY = 0;
  let tracking = false, dragging = false, justDragged = false;

  const setX = (x, animate) => {
    row.style.transition = animate ? "transform .25s ease" : "none";
    row.style.transform = x ? `translateX(${x}px)` : "";
  };

  row.addEventListener("pointerdown", e => {
    if (!e.isPrimary) return;          // a second finger is ignored
    startX = e.clientX;
    startY = e.clientY;
    tracking = true;
    dragging = false;
    justDragged = false;               // in case the last drag never got its click
  });

  row.addEventListener("pointermove", e => {
    if (!tracking) return;
    const mx = e.clientX - startX, my = e.clientY - startY;
    if (!dragging) {
      if (Math.abs(mx) < 10 && Math.abs(my) < 10) return;              // too small to tell yet
      if (Math.abs(my) >= Math.abs(mx)) { tracking = false; return; }  // a scroll, not a swipe
      dragging = true;
    }
    setX(mx * FOLLOW, false);          // follows the finger, both directions
  });

  const end = () => {
    if (!tracking) return;
    tracking = false;
    if (!dragging) return;
    justDragged = true;                // the click that follows a drag isn't a tap
    setX(0, true);                     // spring back
  };
  row.addEventListener("pointerup", end);
  row.addEventListener("pointercancel", end);

  // with a mouse, releasing after a drag still counts as a click on the row: don't let it play the song.
  // (a finger that moved isn't a tap on ios, so on the phone this never triggers)
  row.addEventListener("click", e => {
    if (justDragged) {
      e.stopPropagation();
      justDragged = false;
    }
  });
}
