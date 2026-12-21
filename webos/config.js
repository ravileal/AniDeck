// Where the TV app finds the anime-tracker server.
// Override at runtime with ?server=http://other-host:port on the app URL.
window.ANIME_TRACKER_SERVER = 'http://192.168.1.12:8482';

// Which page of that server the shell hands the TV over to.
// "/" is now the 10-foot shelf route (spec 55). The shell detects TV mode
// from the route (or UA) and serves the TV shell.
window.ANIME_TRACKER_TV_ROUTE = '/';
