// Vercel Web Analytics: counts visits. The address bar holds the Drive folder ID and key, so only the page path is sent.
window.va = (...args) => { (window.vaq ||= []).push(args); };
window.va('beforeSend', (event) => { const { origin, pathname } = new URL(event.url); return { ...event, url: origin + pathname }; });
document.head.append(Object.assign(document.createElement('script'), { src: '/_vercel/insights/script.js', defer: true }));
