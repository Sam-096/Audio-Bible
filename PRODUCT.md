# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Ionic 8 + Angular 21 web app, wrapped by Capacitor 8 for Android and iOS; also deployed as a web app on Vercel.)

## Users

Telugu-speaking Christians, across four confirmed situations:

- **Elderly and low-literacy listeners** who listen more than they read. They need large targets, high contrast and little English.
- **Daily devotional readers** who read along with the audio in morning or night quiet time.
- **Commuters** who mostly listen with the screen locked and use voice search to jump to a verse hands-free.
- **Church and group use**, where a phone plays a chapter aloud for a fellowship or service.

## Product Purpose

Speak Lord is an open-source Telugu Bible audio reader. The user picks a book, chapter or verse, or says one aloud ("యోహాను మూడవ అధ్యాయం పదహారవ వచనం", "John 3:16"), and hears natural Telugu audio of it, with the current verse highlighted. Playback continues in the background and on the lock screen, and the audio is cached on the device for offline listening.

Success means a listener reaches the passage they want and hears it within seconds, whatever their reading ability.

## Positioning

- **Native Telugu audio.** Every verse is pre-generated with Sarvam Bulbul, so pronunciation is native, not robotic.
- **Telugu voice navigation.** A spoken Telugu or English request becomes a book, chapter and verse through a deterministic parser, with no LLM guessing.

## Operating Context

The app is used one-handed on a phone, often in low light (night devotion) or in motion. Audio often plays with the screen off. In a group, one phone is shared or put on a speaker.

## Capabilities and Constraints

- **Reading:** a reader with verse highlighting, and a book and chapter picker covering 66 books (OT and NT tabs, search).
- **Player:** a mini player with previous and next verse, play and pause, and speed. It can continue into the next chapter.
- **Settings:** dark mode, text size, playback speed, an offline audio cache and a server address override.
- **Voice search:** press the mic, speak for up to 8 seconds, then `POST /api/v1/voice/navigate` (Sarvam Saaras STT).
- **Fonts:** Noto Sans Telugu is bundled (OFL) so the app works offline. No external font requests.
- **Script:** Telugu needs generous line height (about 1.8 to 1.9) for vowel signs and conjuncts.

## Brand Commitments

- **Name:** Speak Lord · తెలుగు బైబిల్ ఆడియో.
- **Identity:** Swiss public-service web (reference set by the owner: Swissgrid, Betty Bossi, Switzerland Travel Centre, ETH Zürich). Black ink on white by day, near-black at night; one red, reserved for "now" (the verse being spoken, the live mic). Controls are ink. Hairline and heavy rules carry structure; no gradients, glows, glass or shadows. Book families keep small square colour marks in the picker only.
- **Direction:** minimalism in the Swiss design tradition (stated by the owner). That means grid, restraint, typographic hierarchy and no ornament.

## Evidence on Hand

- **Text:** the Telugu scripture text and book names are served by the backend.
- **Assets:** no logo artwork exists beyond `mobile/public/favicon.ico`. Do not invent testimonials or usage numbers.

## Product Principles

1. **Listening first.** Audio is the product, and the text supports it.
2. **Telugu first.** English appears only as a secondary aid.
3. **Reachable by anyone.** Targets are large, contrast is high and copy is short.
4. **Quiet surface.** Nothing competes with scripture.

## Accessibility & Inclusion

- **Readers:** many users are elderly. Targets are at least 48px, body text contrast is above 7:1, and text scales up to 1.6×.
- **Motion:** honor `prefers-reduced-motion`.
- **Screen readers:** label every icon-only control.
