// An audio track can start after the picture or have gaps. ffmpeg writes raw samples and WAV without
// them, which moves every later sound earlier, so this filter puts the silence back.
export const KEEP_AUDIO_TIME = 'aresample=async=1:first_pts=0'
