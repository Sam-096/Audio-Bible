> **Superseded 2026-12-18.** The owner replaced the "Night convention" direction with Swiss design (see PRODUCT.md, Brand Commitments). THESIS: Swiss public-service web. OWN-WORLD: ink #111 on white / #f2f2f2 on #0d0d0d, one red (#c8001e / #ff5c5c) for "now", hairline and 2px rules, 4px radii, no gradients/glows/glass. FIRST VIEWPORT: heavy rule, 80px chapter numeral, book name, verses with hanging numbers. The contract below is kept for history only.

---
version: 1
slug: "mobile-src"
primary_target: "mobile/src"
related_targets: []
---

# Surface brief: Speak Lord app shell (reader, player, voice sheet, picker, settings)

- **Scope:** the whole mobile app UI in `mobile/src`.
- **Mode:** Operate. The listener completes a task: reach a passage and hear it.
- **Audience and job:** see PRODUCT.md.
- **Constraints:**
  - Telugu-first.
  - Targets of at least 48px.
  - Text contrast above 7:1 for verses.
  - Reduced-motion support.
  - Offline fonts only.
  - Ionic 8 standard controls.
- **Owner's pin, in their words:** "UI like Gemini mobile with gradients, motion kits like world class top mobile apps". Gemini sets the craft bar, not the world.

## Direction contract

**THESIS:** Speak Lord is a night gospel meeting in your hand. Stage light falls on whatever is being spoken now, and everything else sits quietly in the indigo dark. It refuses the generic AI-assistant look, which is a multi-hue glow on near-black with nothing Telugu or scriptural about it.

**OWN-WORLD:**
- **Night ground:** indigo night (#0f1024), with surfaces lifting in violet-tinted steps and lilac-white text.
- **Dawn mode:** the same world at first light, with a pale lilac haze.
- **Stage wash:** one gradient, amber #ffb547 to rose #ff6b8b to violet #8b7bff. Its warm amber end is reserved for "now": the spoken verse and the live mic.
- **Book families:** each has a transit-line colour (a donation from the transit map).
- **Shapes:** soft 16–24px radii and pill controls.
- **Motion:** expo-out and spring.

**STORY:**
1. A listener opens the app to a chapter in the dark.
2. They see one warm wash on the verse being read, and understand that "this is speaking now".
3. They tap a verse to move the light, or press the glowing mic and say a passage. The wash swells with their voice, then the passage lights up and plays.

**FIRST VIEWPORT:**
- **Header:** on the indigo sky, the chapter title button on the left. On the right, a mic orb with a gradient rim, and the "Aa" settings button.
- **Chapter heading:** the Telugu book name in bold, with a large light-weight chapter numeral.
- **Verses:** at 20px with 1.9 leading.
- **Signature move (the stage light):** a blurred amber-rose wash behind the active verse that springs from verse to verse as playback advances.
- **Player:** pinned at the bottom on a raised violet surface, with a gradient progress line. The play button has an aura ring that rotates while playing, sits still when paused and sweeps while loading.

**FORM:** grounded candidate 7 of 7 (night gospel convention stage light). seed:bbdc8842f1971cb9.

**Raises from the declined challengers:**
- **Transit map:** book-family line colours in the picker.
- **Star atlas:** amber reserved for "now".
- **Emission rail:** states carried by shape and motion, not hue alone.
- **Saville sleeve:** the found passage owns the voice sheet.

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
