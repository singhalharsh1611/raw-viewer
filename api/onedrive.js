// Opens an "Anyone with the link" OneDrive folder the way a visitor's browser does, and returns the short-lived visitor key
// Microsoft gives out. Browsers cannot do this one step from another website. File lists and photos never pass through here.
const ID = /^onedrive!([a-z0-9-]{1,80})!(personal|sites|teams)!([\w-]{1,120})!([\w-]{20,200})$/i;
const no = (error, status = 400) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
const PRIVATE = 'This OneDrive link asks for a sign-in. Ask the owner to share it with "Anyone with the link".';

export async function POST(request) {
  const m = ID.exec((await request.json().catch(() => null))?.id);
  if (!m) return no('That is not a OneDrive folder link.');
  const [, tenant, kind, name, share] = m, host = `https://${tenant}.sharepoint.com`, site = `${host}/${kind}/${name}`;
  const ask = (url, options) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000), ...options });
  try {
    const visit = await ask(`${host}/:f:/${{ personal: 'g/personal', sites: 's', teams: 't' }[kind]}/${name}/${share}`);
    if (visit.status === 404) return no('This OneDrive folder was not found. The link may have been removed.', 404);
    const cookie = visit.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => c.startsWith('FedAuth=')).join('; ');
    const dir = new URL(visit.headers.get('location') || '/', host).searchParams.get('id') || '';
    if (!cookie || !dir.startsWith(`/${kind}/`)) return no(PRIVATE, 403);
    const parts = dir.split('/'), library = parts.slice(0, 4).join('/'), inside = parts.slice(4).map(encodeURIComponent).join('/');
    const list = await ask(`${site}/_api/web/GetListUsingPath(DecodedUrl=@a1)/RenderListDataAsStream?@a1=${encodeURIComponent(`'${library.replaceAll("'", "''")}'`)}&RootFolder=${encodeURIComponent(dir)}&TryNewExperienceSingle=TRUE`, {
      method: 'POST', headers: { cookie, accept: 'application/json;odata=verbose', 'content-type': 'application/json;odata=verbose' },
      body: JSON.stringify({ parameters: { RenderOptions: 5707527, AllowMultipleValueFilterForTaxonomyFields: true, AddRequiredFields: true } }),
    });
    if (!list.ok) return no(PRIVATE, 403);
    const s = (await list.json()).ListSchema || {}, key = (s['.driveAccessToken'] || '').replace('access_token=', ''), drive = s['.driveUrl'], media = s['.mediaBaseUrl'];
    if (!key || !drive || !media) return no('OneDrive answered in a way this app does not understand.', 502);
    const root = await (await ask(`${drive}/root${inside ? `:/${inside}` : ''}`, { headers: { authorization: `Bearer ${key}` } })).json();
    if (!root.id) return no('OneDrive did not open this folder.', 502);
    let until = Date.now() + 3600e3;
    for (const part of key.split('.')) try { until = JSON.parse(Buffer.from(part, 'base64url')).exp * 1000 || until; } catch {}
    return Response.json({ key, until, drive, media, root: root.id, name: root.name }, { headers: { 'Cache-Control': 'no-store' } });
  } catch { return no('Could not reach OneDrive. Try again in a moment.', 502); }
}
