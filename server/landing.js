// Embed only the public snapshot. Escape '<' even inside inert JSON script tags.
export function renderLanding(template, snapshot) {
  if (!snapshot?.latestIds?.length) return template;
  const safe = JSON.stringify(snapshot).replaceAll('<', '\\u003c');
  return template.replace('<!--public-feed-->', () =>
    '<script type="application/json" id="public-feed">' + safe + '</script>');
}
