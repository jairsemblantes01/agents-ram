// Confirmación fuerte para acciones que no se pueden deshacer (eliminar un proyecto
// del equipo): hay que escribir el nombre exacto del proyecto para habilitar el botón.
// window.confirmByName({ after, name, message, action, onConfirm, onCancel })
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  window.confirmByName = function confirmByName({ after, name, message, action = 'Eliminar', onConfirm, onCancel }) {
    after.parentNode.querySelectorAll(':scope > .confirm-name').forEach((x) => x.remove());
    const box = document.createElement('div');
    box.className = 'confirm-name';
    box.setAttribute('role', 'group');
    box.innerHTML = `
      <p class="confirm-name-text">${esc(message)}</p>
      <label class="confirm-name-label">Para confirmar, escribe el nombre del proyecto: <b>${esc(name)}</b>
        <input type="text" spellcheck="false" autocomplete="off" aria-label="Nombre del proyecto">
      </label>
      <div class="confirm-name-actions">
        <button type="button" class="danger confirm-name-ok" disabled>${esc(action)}</button>
        <button type="button" class="confirm-name-cancel">Cancelar</button>
      </div>
      <p class="confirm-name-err lib-msg bad" role="alert"></p>`;
    after.insertAdjacentElement('afterend', box);
    const input = box.querySelector('input');
    const ok = box.querySelector('.confirm-name-ok');
    const err = box.querySelector('.confirm-name-err');
    const matches = () => input.value.trim() === String(name).trim();
    const close = () => { box.remove(); };
    const cancel = () => { close(); if (onCancel) onCancel(); };

    input.addEventListener('input', () => { ok.disabled = !matches(); err.textContent = ''; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); if (matches()) ok.click(); }
      if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    });
    box.querySelector('.confirm-name-cancel').addEventListener('click', cancel);
    ok.addEventListener('click', async () => {
      if (!matches()) return;
      ok.disabled = true;
      input.disabled = true;
      try { await onConfirm(); close(); } catch (e) {
        err.textContent = e.message;
        ok.disabled = false;
        input.disabled = false;
      }
    });
    input.focus();
    return { close };
  };
})();
