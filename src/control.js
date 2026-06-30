'use strict';

document.querySelectorAll('button.tile').forEach((btn) => {
  btn.addEventListener('click', () => {
    window.api.activate(btn.dataset.mode);
  });
});
