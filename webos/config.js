// Where the TV app finds the anime-tracker server.
// Override at runtime with ?server=http://other-host:port on the app URL.
window.ANIME_TRACKER_SERVER = 'http://192.168.1.12:8481';

// Which page of that server the shell hands the TV over to.
// "/tv" is the 10-foot shelf route (T37 F1+F2). While that route does not exist
// in apps/web/src/routes.tsx, use "/?tv=1": the shell detects TV mode from the
// query string and no dead "Página não encontrada" can reach the screen.
// Switch back to "/tv" — and repackage — once the route is in the build.
window.ANIME_TRACKER_TV_ROUTE = '/tv';
