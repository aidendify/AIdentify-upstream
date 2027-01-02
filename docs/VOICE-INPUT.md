# Voice input for the Chief chat

The microphone beside the Chief / Workplace message box records with MediaRecorder (WebM/Opus where supported, MP4 on Safari). Tap once to start and again to stop; recording stops automatically after 60 seconds. The browser converts the recording to 16 kHz mono 16-bit WAV, so the server needs no ffmpeg, Python or speech model.

POST /api/workplace/transcribe accepts {"format":"wav","audio":"<base64>"} and an optional agent_id. It returns text, the detected language code and name, the model and the duration. The signed-in account defines the workspace. Audio is processed in memory and is not stored by this endpoint.

Limits: 60 seconds, 3 MB request body, one transcription at a time per workspace, 10 requests per minute and 100 per hour. Rate limits are in memory in the single PM2 process.

The transcript is added to the message box for editing. "Auto-send voice messages" is off by default and is saved in the browser. The Chief is instructed to reply in the detected language unless the user asks for another one.

Transcription goes through OpenRouter using the existing OPENROUTER_API_KEY. A customer with their own OpenRouter key uses that key; other personal-key providers are refused rather than silently using the platform key.

| Optional variable | Default |
| --- | --- |
| AI_MODEL_VOICE | google/gemini-3-flash-preview |
| AI_FALLBACKS_VOICE | google/gemini-3.1-flash-lite (comma-separated) |

Credits are charged from the provider's reported cost through the existing wallet. Usage is logged under the model name with agent "Voice transcription".

No additional server installation is required. Deploy the app normally and restart it. The site must use HTTPS (or localhost) for microphone access.
