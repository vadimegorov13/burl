// Profile pictures at the size they're drawn, for the hosts that can resize them.

const GITLAB = [16, 24, 32, 48, 64, 96]; // sizes every GitLab server offers

/** The address of `url` drawn `size` points wide, on a screen with `scale` pixels to a point. */
export function sizedPicture(url, size, scale = 2) {
  if (!url || !/^https?:/i.test(url)) return url || null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const px = Math.ceil(size * Math.max(1, scale));
  if (/(^|\.)githubusercontent\.com$/.test(u.hostname) || /(^|\.)gravatar\.com$/.test(u.hostname)) u.searchParams.set('s', px);
  else if (u.pathname.includes('/uploads/-/system/')) u.searchParams.set('width', GITLAB.find((w) => w >= px) || GITLAB[GITLAB.length - 1]);
  else return url;
  return u.href;
}
