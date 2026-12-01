/* global Response, URL */
import verificationHtml from './public/zoho-domain-verification.html';

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname !== '/zoho-domain-verification.html') {
      return env.ASSETS.fetch(request);
    }

    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    return new Response(request.method === 'HEAD' ? null : verificationHtml, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex',
      },
    });
  },
};
