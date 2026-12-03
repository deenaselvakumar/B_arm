// Text shown on the first-login consent screen and again whenever system_config.monitoring_policy_version changes.
const CONSENT_TEXT = {
  title: 'Before you start: how MyZenV2 monitors work time',
  points: [
    'Monitoring runs ONLY while you are punched in and not on a break. Nothing is observed outside those times.',
    'It records which application (and website host) is in front, how long you were active or idle, and COUNTS of keystrokes and mouse clicks/movement per 5-minute block to measure activity. It never records which keys you press, what you type, where the mouse is, your clipboard, passwords or messages. The window title is read on this PC only to classify the app (for example a Claude or YouTube tab) and is never stored or sent.',
    'If your organisation turns screenshots on for your team, a reduced-size (and, if configured, blurred) screenshot is taken every few minutes while you work. Screenshots are kept in a private store, visible only to your manager, every view is logged, and they are deleted automatically after the retention period set by your organisation.',
    'Your manager sees your punches, breaks, time logs, app usage and productivity reports. Other employees cannot see your data.',
    'Your acceptance is recorded with the date and this computer\'s name. You can read this notice again from Settings.',
  ],
}

module.exports = { CONSENT_TEXT }
