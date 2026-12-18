# Aether and Zoom

## What works now (no Zoom account for Aether)
- **Settings > Zoom meetings**: paste an invitation link, press *Open in Zoom*. Aether converts it to a `zoommtg://` address (only zoom.us / zoomgov.com links, 9 to 11 digit meeting numbers) and opens it in the Zoom app on this PC. Aether joins **as the person signed in to Zoom**.
- **Tool "Join Zoom meetings"** (Settings > Tools, off until switched on): the model can do the same when you give it a link in the chat.
- Listening: the existing Hearing feature hears the sound this PC plays, so Aether can follow the meeting from your speakers.

## A separate bot that joins by itself (not built: needs Zoom accounts)
Zoom's Meeting SDK for Windows (C++) could make Aether a real participant, but it needs things only the person can set up:
1. A Zoom account, and an app made at marketplace.zoom.us (type *General app*). Gives a Client ID and Client Secret.
2. The Meeting SDK for Windows files, downloaded from the Zoom developer site by the person (licence terms to accept; not downloaded here).
3. Since 2 March 2026 an app joining meetings of other accounts needs an **OBF token**: a person in the meeting authorises the app once (OAuth, scope `user:read:token`), and the app joins only while that person is in the meeting. Joining as a user needs a ZAK token instead.
4. For recording or transcripts that keep going without a person, Zoom offers **RTMS** (Real-Time Media Streams): the host authorises the app, and it receives audio, video and transcript.
5. Then Aether would store the Client ID/Secret in the encrypted vault and use the SDK from a helper program.

Sources: Zoom developer forum "Updates to Meeting SDK Authorization FAQ"; Zoom Meeting SDK Linux/Windows docs; github.com/zoom/rtms.
