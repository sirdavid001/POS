/* global Response, URL */
export default {
  fetch(request) {
    const url = new URL(request.url);
    url.protocol = 'https:';
    url.hostname = 'quickpos.com.ng';
    url.port = '';
    return Response.redirect(url, 301);
  },
};
