# AI kit for the school's Server PC

The app's AI is **Gemma 4 26B** (Google, Apache-2.0), run by llama.cpp's `llama-server` on the
Server PC. Nothing here needs the internet at the school. The kit is made on a PC that has
internet, carried on a USB drive, and copied onto the Server PC.

The Server PC needs about 40 GB of free memory and 30 GB of free disk for this model.

## Make the kit (on a PC with internet)

Put these in one folder on the USB drive, say `ict-ai-kit`:

1. **The model**, 26.9 GB: `gemma-4-26B-A4B-it-Q8_0.gguf` from
   <https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF>. Keep the file name as it is.
2. **`manifest.json`** from this folder. It names the model file and holds its checksum.
3. **llama.cpp for Windows**: the Windows x64 CPU zip from
   <https://github.com/ggml-org/llama.cpp/releases>. Unzip it and copy **everything** in it
   (`llama-server.exe` and all the `.dll` files) into the same folder.

The USB drive must be formatted as exFAT or NTFS. FAT32 cannot hold a file this large.

## Put it on the Server PC

1. Copy everything in the kit folder into `C:\ProgramData\ICT App\server\ai\`
   (make the `ai` folder if it is not there).
2. Check the model copied whole. In PowerShell:

   ```powershell
   Get-FileHash "C:\ProgramData\ICT App\server\ai\gemma-4-26B-A4B-it-Q8_0.gguf" -Algorithm SHA256
   ```

   The answer must be the `sha256` in `manifest.json` (capital or small letters do not matter).
   If it differs, copy the file again.
3. Nothing needs restarting. The server reads the folder the next time someone uses the AI.

## Check

Sign in on the Server PC as a teacher and make a quiz or a lesson plan with AI. Before the kit is
there, the page says AI is not installed; after, it offers the form. The first one takes longest
(a few minutes), because the model has to load.

No screen shows the model's name yet. To be sure which model is in use, open `manifest.json` in
the `ai` folder.

If it does not start, read `C:\ProgramData\ICT App\server\ai.log`.

## Changing the model

The server runs whatever `manifest.json` names; no code changes. To use another model, put its
`.gguf` file in the folder and change `name`, `file` and `sha256` in `manifest.json`.
