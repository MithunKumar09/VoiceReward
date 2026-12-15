# VoiceReward engineering explainer

VoiceReward makes a daily speaking exercise short enough to complete on a phone. A participant opens the daily challenge, records for 10–30 seconds, listens to the draft, and chooses whether to upload it. The app awards 100 XP after acceptance and shows the completed day, streak and level. The reward reflects technical acceptance and carries no monetary value.

## The submission boundary

The browser saves a finalized recording and a stable request identity before starting the upload. The Next.js server verifies the account and current consent, bounds the request body, and parses the WebM/Opus packets to check duration and validity. PostgreSQL then determines the challenge date in Asia/Kolkata, locks acceptance, and writes the audio, completion and XP together. Independent unique constraints cover both the account/date and account/request ID. A replay of the same accepted request can return the original receipt.

An upload can commit just before the network drops. The browser preserves the local intent in that case and checks status when the connection returns. It uploads again only on explicit request where the recorded identity and current consent permit it. This preserves the draft without letting an ambiguous response award XP twice.

PostgreSQL holds the audio bytes and the reward metadata at this scale. A 512 KiB limit and a cap of 250 retained recordings keep the local workload bounded, while one row keeps audio and the award in the same transaction. Private object storage would be the next step as audio volume or retention needs grow. That change would need a deliberate staging and reconciliation protocol because a database transaction cannot directly commit a storage object.

## Privacy and limits

Profile deletion clears uploaded audio and leaves the accepted day and XP intact. The browser identity is anonymous and depends on retaining that browser’s storage. The release fallback is English while Kannada wording awaits fluent review.

The server can test that audio decodes and meets the technical contract. The demo makes no judgement about speaker identity or answer quality. Draft recovery depends on the browser retaining IndexedDB data. The local microphone checks cover desktop Windows Chrome and one physical Android device.

## Evidence and time

The local database suite passed 145 assertions, including races for duplicate XP and the 250-record capacity limit. Browser tests covered concurrent onboarding, offline recovery and a response lost after commit. Two physical recordings lasted 30,000 ms and 29,999 ms, each awarded 100 XP, and each was immediately deleted from Profile. PostgreSQL kept both reward rows with null audio bytes.

The recorded local hardening and physical-device sessions total 39 min 52 s. This covers the measured sessions only. The remaining production checks cover actual CAPTCHA configuration, operator contact, and independent HTTPS verification. [Verification and operating procedures](RELEASE.md)
