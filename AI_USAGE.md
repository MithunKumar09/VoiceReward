# AI assistance disclosure

VoiceReward was developed with OpenAI ChatGPT and Codex assistance. This describes assistance used for the assessment and its engineering artifacts. The running application has no AI dependency or AI processing of recordings.

| Area | Assistance used |
| --- | --- |
| Planning and design | Reviewed the supplied materials and interface references, researched platform constraints and relevant company context, compared storage models, and helped draft the engineering plan and concurrency, privacy and recovery decisions. |
| Implementation | Helped write the Next.js interfaces and route handlers, Supabase migrations and permissions, media validation, recorder lifecycle, XP acceptance and browser recovery. Helped draft the Kannada copy and assemble the bilingual review sheet. |
| Verification | Authored and ran automated tests, diagnosed failures, reviewed database and browser results, and drove local verification tooling. The test log separates automated and simulated input from physical-device observations and marks unverified gates. |
| Documentation | Drafted the README, explainer, verification notes and this disclosure. The application screenshots come from the running local build with simulated browser audio. |

The candidate supplied scope and constraints, approved architecture and execution milestones, chose the English-only fallback while Kannada wording awaits review, and participated in the physical desktop and Android microphone checks. The recorded verification distinguishes these actions from AI-assisted design, coding, test automation and analysis. [Verification summary](docs/RELEASE.md#verification)

The six original reference PNGs are preserved separately in the workspace. Their filenames attribute them to ChatGPT Image, while the source prompts and generation history are unavailable in this repository.
