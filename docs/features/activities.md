# Activities

An activity is one recorded workout. This page covers what Stride shows for one, how you find activities, and what you can change. For getting activities in, see [Importing data](importing.md) and [Integrations](integrations.md). For who can see them, see [Sharing, privacy and followers](sharing-and-privacy.md).

## Where activities come from

```mermaid
flowchart LR
    U[Upload a .fit, .gpx, .tcx or .gz file] --> P
    B[Bulk import ZIP or folder] --> P
    G[Garmin Connect sync] --> P
    S[Strava sync] --> P
    A[API key upload] --> P
    P[Same pipeline: validate, parse, deduplicate, store] --> N[Activity]
    N --> D[Thumbnail, location and notifications follow in the background]
```

Whatever the source, an activity goes through the same steps, so duplicates are caught the same way: the same effort recorded twice becomes one activity, with each recording kept as a source (see [Duplicate detection](importing.md#duplicate-detection)). The thumbnail, the reverse-geocoded location and notifications arrive a little later, because they are produced in the background (see [Background work and failure handling](../getting-started/background-work-by-module.md)).

## The activity page

| Section | What it shows |
| ------- | ------------- |
| Header | Name, type, start time, location, owner and, for you, the actions menu |
| Map | The route, when the activity has GPS and its map is not hidden: start and finish markers, direction chevrons, numbered split markers, and a colour gradient by pace, speed or heart rate when recorded. Select a point or split to see its values and seek replay there, and use the fullscreen control where the browser supports it. Without WebGL2, or if the map code fails to load, it falls back to a plain route; if the map style fails to load, a notice says so |
| Replay | Play back the route over time: see [Activity replay](#activity-replay) |
| Splits chart | A bar chart of pace or speed for each split; selecting a bar or a split marker highlights the same split on the map and elevation chart and seeks replay to that split |
| Metrics | Distance, time, pace or speed, elevation gain and loss, calories, heart rate, power and cadence when recorded |
| Charts | One chart per recorded stream: heart rate, power, cadence, elevation, speed, pace and temperature, against distance or time. Selecting a point on the map or elevation chart keeps both on the same position and seeks replay there. One switch changes every chart, is remembered on the device and shows when the activity has both; an activity whose distance along the way is not known is charted against time |
| Heart-rate zones | Time spent in each zone |
| Laps | A table of laps |
| Workout sets and steps | Sets, and the steps of a structured workout |
| Gear | The gear used, linking to its page |
| Photos | The activity's gallery |

### Activity replay

A single activity with a visible map and at least two route samples has a replay card. Playback moves a marker along the route and shows the travelled part highlighted and the rest muted. The card has play and pause, a scrubber, speeds of 1x, 2x, 4x and 8x, a jump to any split, a follow-camera switch and a reduced-motion switch, and a current-stats readout of elapsed time, distance, pace or speed, elevation and heart rate when recorded. With the controls focused, Space toggles playback and the left and right arrows scrub by five seconds. Playback pauses when the tab is hidden, and playing from the end restarts from the beginning. Reduced motion places the marker on recorded samples instead of interpolating between them. Selecting a map point, a split marker, a split bar or the elevation chart seeks the replay playhead, and the playhead keeps the elevation crosshair and selection in step during playback. A multisport parent has no replay; open each leg to replay it.

### How the numbers are computed

What the device recorded wins: distance, timer time, ascent and descent, average and maximum speed, heart rate, power, cadence and laps come from the file when it holds them. Stride computes a value only when the file lacks it, with the same rules for .fit, .gpx and .tcx files. Strava sync keeps Strava's own totals and computes what Strava does not send (the elevation chart and loss, normalized power, average cadence and lap power) with the same rules.

- **Cleaning.** Before anything is computed from a file, a position at 0,0 is dropped, and so is a position or speed faster than the sport allows: 12 m/s on foot, 35 m/s on a bike, 6 m/s swimming, 10 m/s rowing, kayaking or paddleboarding and 50 m/s otherwise, sailing and surfing included. A position is judged with the stretch of consecutive fixes it belongs to: a jump is dropped when the track comes back from it or when it lasts fewer than three fixes, and a longer stretch the track carries on from, such as after a transfer during a pause, is kept. A heart rate of 0 is a dropout and counts as missing. A value no device can record, such as negative calories or a lap of a billion kilometres, is ignored and the rest of the file kept, and a file holding a recording longer than 24 days is refused.
- **Distance in .tcx files** is the sum of the lap totals. Without them it is what the trackpoint distance counter advanced, even when the counter starts above zero or restarts. In a multisport .fit file each leg counts only the distance covered in it.
- **Averages** of heart rate, power, cadence and speed weigh each sample by the time until the next one, so a watch that records more often while you move does not skew them. A cadence of 0 is left out of the average, together with the time it lasted; a power of 0 counts.
- **Pauses.** A gap between samples longer than both 15 seconds and three times the usual gap of the recording is a pause: it adds no moving time, and in an average or a heart-rate zone it counts as no more than that threshold.
- **Moving time and distance.** You are moving while your speed is at least 0.5 m/s (0.3 m/s on water). For a GPS track, the straight-line distance covered over 10 seconds must also give that speed, so GPS jitter while you stand still counts neither as moving time nor as distance.
- **Maximum speed** is the fastest 5 seconds, not the fastest single sample.
- **Normalized power** is the standard 30-second rolling average of power; an activity or lap with less than 30 seconds of power has none.
- **Elevation.** The elevation chart shows the recorded elevation smoothed over 10 seconds (at least ten samples on a sparse recording), and Stride's gain and loss count only climbs and descents of at least 3 m on that series, so a flat route gains nothing from barometer or GPS noise. A device's own totals are kept and can differ from the chart.
- **Calories.** The calories the device or Strava recorded are kept. When there are none, Stride estimates them from the active time, by the first of these the activity has what it needs for: average power, for a ride (the work done at a cyclist's 24% efficiency); average heart rate, with your weight, age and sex (the Keytel equations, which need male or female); or the activity type's metabolic equivalent and your weight. Your weight is the latest you logged on or before the activity's day, else the earliest after it, and your birthdate and sex come from your profile. An activity without enough for any of them has no calories. An estimate is marked **≈** and names its method under the value. Changing your birthdate or sex, or adding, editing or deleting a weight, estimates the affected activities again; recorded calories never change. A multisport activity's calories are the sum of its legs.
- **Laps.** The device's laps when it recorded any; otherwise one lap per kilometre (per mile when you use imperial units) of moving distance, over the whole activity, so the laps add up to the activity.

Activities that recorded no calories, including those imported before v0.22, get their estimate in the background after startup and are checked again once a day. Activities imported before v0.22 are recomputed from their original file after the upgrade; see [Changes from v0.21 to v0.22](../integrate/changes-v0.21-to-v0.22.md#before-you-upgrade). An activity whose original file was removed by the [retention setting](server-settings.md#data-retention) keeps its values and is not recomputed by later versions.

### Workout step and set names

A workout step shows the name you gave it on your device when its file carries one; otherwise Stride shows the exercise name from the FIT exercise profile, and the exercise category when only that is known. A set shows the name of the step with the same exercise, or the profile name when there is none. A custom step name is part of the activity: it follows the activity's visibility and the Hide workout sets and steps setting, and it is included in your own profile export only.

### Heart-rate zones

Zones are computed when you open the activity, not stored, so changing your maximum heart rate updates old activities too. A zone holds the time spent in it, not a count of samples. The boundaries are 60, 70, 80 and 90 % of your maximum heart rate. The maximum is the value in your profile; without one, Stride uses 220 minus your age from your birthdate. Without either there are no zones.

## Multisport activities

A multisport .fit file (a Garmin triathlon, duathlon or brick workout, recorded as the FIT activity type `auto_multi_sport`) becomes one **multisport** activity made of its **legs**, one per sport. The transitions between sports are legs too.

- **The parent page** shows the totals of the whole effort, one map that joins the routes of the legs, a table of the legs and a switcher to open each leg. A leg's page has the usual sections for its own sport and links back to the parent.
- **Privacy is set on the parent** and applies to every leg. A leg's visibility and hide switches cannot be edited on their own.
- **Deleting.** A leg cannot be deleted on its own; deleting the parent deletes all of its legs.
- **Lists and feeds** show the multisport activity once, not its legs.
- **Totals.** The [summary](#finding-activities) and your [goals](goals.md) add up each leg under its own sport, so the swim counts as swimming and the ride as cycling; the multisport activity itself adds nothing on top. The number of activities counts a triathlon once overall, and each leg once under its own sport.

## Finding activities

- **Home:** your week and month totals and goal progress, and a feed with two tabs: **My activities** and **Following** (what the people you follow share with you), newest first.
- **Search:** find activities by name, and filter by activity category.
- **Lists:** a user's page, and a gear's page, list their activities. Lists can be sorted by start time, name, type, location, distance, duration, pace, elevation, calories or average heart rate. An activity card shows a compact route preview when the activity has GPS and its map is visible: the map thumbnail, or a small route sketch when offline or no thumbnail is available, loaded as the card scrolls into view. The activities page has a **List** and **Map** switch: map view draws the routes of the activities on the current page, each with a marker that selects the activity and links to it. Map tiles are loaded only while online.
- **Summary:** totals for a week, month, year or your whole history, optionally for one activity type. Weeks start on your first day of the week.
- **Heatmap:** a map of where you have been, from the routes of your own activities: the more of your activities pass a place, the brighter it is. Filter it by activity type and dates; a multisport activity's legs count under their own sport and under the multisport type. Hidden and virtual activities (Zwift and the like) are left out. Only you can see your heatmap.

## Offline viewing

In the web app, the activity pages you view are saved in the browser's IndexedDB: each activity list page you open, the activities on it, and the details, route, laps and charts of an activity you open. While the browser cannot reach the server, Stride says so with a banner and stays read-only, showing those saved pages instead of an error; editing, uploading, likes, comments and photo changes are hidden or disabled until the connection returns. Saving a copy does not download map tiles, and the map falls back to a plain route sketch offline. Only the most recent saved data is kept (up to 60 entries within about 4 MB, with entries older than two weeks and the oldest ones removed first), and hidden activity fields stay masked for whoever signed in. Signing out, a refused or expired session, deleting your account or switching account removes the saved copy.

## Changing an activity

Open the actions menu on your own activity.

| Field | Notes |
| ----- | ----- |
| Name | |
| Description | Visible to whoever can see the activity |
| Private notes | Visible only to you |
| Type | Changing it changes how the activity counts in [goals](goals.md) and summaries |
| Gear | The [gear](gear.md) used |
| Visibility | Public, followers or private |
| Hide this activity from everyone | Removes it from lists, feeds and goals |
| Hide from others | Hides individual details: start time, location, map, heart rate, power, cadence, elevation, speed, pace, laps, workout sets and steps, gear, calories |

You can also **add a photo** (images only) and **delete** the activity. Deleting removes its laps, streams, photos, thumbnail, stored source file, likes and comments as well. Who can like and comment is described in [Likes and comments](sharing-and-privacy.md#likes-and-comments).

### Visibility and hiding details

New activities take your defaults from **Settings → My profile → Privacy**. To change every activity you already have at once, use **Existing activities visibility** there. The defaults and the per-activity switches are described in [Sharing, privacy and followers](sharing-and-privacy.md).

### Saving over someone else's edit

Each activity carries a version. If you save an activity that changed since you opened it (for example you edited it on two devices), the save is refused instead of overwriting the other change. Reload and apply your change again. API clients see `412`; see [Errors, concurrency and rate limits](../integrate/errors-and-limits.md#concurrent-edits-with-etag-and-if-match).
