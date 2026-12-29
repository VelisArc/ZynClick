(() => {
  let finished = false;
  const timer = window.setTimeout(fail, 20000);
  function fail() {
    if (finished) return;
    const status = document.getElementById('workspaceBootStatus');
    if (status?.dataset) status.dataset.state = 'error';
    const message = document.querySelector('#workspaceBootStatus [data-boot-message]');
    if (message) message.textContent = 'Unable to open the workspace. Reload to try again.';
  }
  function ready() {
    finished = true;
    window.clearTimeout(timer);
    document.body?.classList.remove('workspace-pending');
    document.getElementById('workspaceBootStatus')?.remove();
  }
  window.ZynWorkspaceBoot = { ready, fail };
})();
