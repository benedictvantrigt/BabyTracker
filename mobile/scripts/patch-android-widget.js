// Runs after `npm install` / `npm ci` and patches react-native-android-widget in two places.
//
// 1. RNWidgetProvider.java: the library throws a tap away when the size it measures from the
//    tap differs from the size the widget was drawn at, and redraws it: the drawn buttons and
//    the tap areas might disagree. On a real phone that ate taps now and then (the launcher
//    reports other sizes during its animations, after a restart or a change of the home
//    screen), so a button seemed not to respond. Napchime's buttons sit apart and every action
//    can be undone, so the tap is carried out anyway; the redraw still happens.
//
// 2. RNWidgetSizing.java: that size measured from a tap (the tapped area's place on screen) is
//    kept and used for every later drawing, until the launcher reports a new size. A tap during
//    a launcher animation could measure a far too low widget, which then stayed drawn as a thin
//    strip with its text and buttons cut off (#145). A measured size is now only used when it
//    lies near the size range the launcher reports for the widget; otherwise the launcher's own
//    size is used. A thin strip measured earlier is ignored the same way, so it mends itself at
//    the next redraw.
//
// Fails when the library changed these lines, so an update can't silently undo it: check the
// new files, then update or drop this patch.
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(
  __dirname,
  '..',
  'node_modules',
  'react-native-android-widget',
  'android',
  'src',
  'main',
  'java',
  'com',
  'reactnativeandroidwidget',
);

const TAP_MARK = '// Napchime: taps are not dropped';
const SIZE_MARK = '// Napchime: measured sizes are checked';

const patches = [
  {
    file: 'RNWidgetProvider.java',
    mark: TAP_MARK,
    done: 'widget taps are carried out after a size correction',
    replacements: [
      [
        `            // Before correction, the image and hit areas may disagree. Consume this tap
            // instead of executing a potentially unintended custom or native action.
            return;
        }
        // A second tap can arrive before the corrective render replaces the old overlays.
        if (RNWidgetSizing.hasOutdatedSize(context, widgetId, incomingIntent)) return;`,
        `            ${TAP_MARK} (scripts/patch-android-widget.js).
        } else if (RNWidgetSizing.hasOutdatedSize(context, widgetId, incomingIntent)) {
            // Drawn at an older size: redraw, and still carry out the tap.
            RNWidgetSizing.updateStoredSize(context, widgetId);
            Data resizeData = RNWidgetJsCommunication.buildData(context, getClass().getSimpleName(), widgetId, "WIDGET_RESIZED");
            RNWidgetJsCommunication.startBackgroundTask(context, resizeData);
        }`,
      ],
    ],
  },
  {
    file: 'RNWidgetSizing.java',
    mark: SIZE_MARK,
    done: 'sizes measured from taps are only used near the launcher size (#145)',
    replacements: [
      [
        `            if (width > 0 && height > 0) return new Point(width, height);`,
        `            if (width > 0 && height > 0 && plausible(context, id, width, height)) return new Point(width, height);`,
      ],
      [
        `        Point previous = getSize(context, id);`,
        `        if (!plausible(context, id, size.x, size.y)) return false;
        Point previous = getSize(context, id);`,
      ],
      [
        `    static Point inferSize(Rect source, Rect padding) {`,
        `    ${SIZE_MARK} (scripts/patch-android-widget.js): a size measured from a tap is
    // only used when it lies near the range the launcher reports. A tap during a launcher
    // animation measured far too low a widget, which stayed drawn as a thin strip (#145).
    static boolean plausible(Context context, int id, int width, int height) {
        Bundle options = AppWidgetManager.getInstance(context).getAppWidgetOptions(id);
        return near(width, options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH),
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH))
            && near(height, options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT),
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT));
    }

    static boolean near(int value, int min, int max) {
        // No range from the launcher: nothing to check against.
        if (min <= 0 || max <= 0) return true;
        int low = Math.min(min, max);
        int high = Math.max(min, max);
        // Room for the launcher's padding, which the measurement exists to correct.
        return value >= low - slack(low) && value <= high + slack(high);
    }

    private static int slack(int size) {
        return Math.max(24, Math.round(size * 0.25f));
    }

    static Point inferSize(Rect source, Rect padding) {`,
      ],
    ],
  },
];

if (!fs.existsSync(dir)) {
  console.log('patch-android-widget: react-native-android-widget is not installed, nothing to patch');
  process.exit(0);
}
for (const { file, mark, done, replacements } of patches) {
  const full = path.join(dir, file);
  let source = fs.readFileSync(full, 'utf8');
  if (source.includes(mark)) continue;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  source = source.replace(/\r\n/g, '\n');
  for (const [original, patched] of replacements) {
    if (source.split(original).length !== 2) {
      console.error(`patch-android-widget: expected code not found once in ${full}; see this script.`);
      process.exit(1);
    }
    source = source.replace(original, patched);
  }
  fs.writeFileSync(full, source.replace(/\n/g, eol));
  console.log(`patch-android-widget: ${done}`);
}
