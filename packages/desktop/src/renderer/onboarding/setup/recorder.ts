// Records one spoken answer. The microphone is held only while a recording runs.
export type Recording = {
  /** Loudness from 0 to 1, for the level meter. */
  level(): number
  stop(): Promise<{ audio: ArrayBuffer; mime: string }>
  cancel(): void
}

export class MicrophoneError extends Error {}

const MIME = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]

export async function startRecording(): Promise<Recording> {
  const stream = await openMicrophone()

  const mime = MIME.find((type) => MediaRecorder.isTypeSupported(type)) ?? ""
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = 256
  context.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const chunks: Blob[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data)
  }

  const release = () => {
    stream.getTracks().forEach((track) => track.stop())
    void context.close().catch(() => undefined)
  }

  recorder.start(1000)

  return {
    level() {
      analyser.getFloatTimeDomainData(samples)

      return Math.min(1, Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length) * 4)
    },
    stop() {
      return new Promise((resolve, reject) => {
        recorder.onstop = () => {
          release()
          new Blob(chunks, { type: recorder.mimeType || "audio/webm" })
            .arrayBuffer()
            .then((audio) => resolve({ audio, mime: recorder.mimeType || "audio/webm" }), reject)
        }

        recorder.stop()
      })
    },
    cancel() {
      recorder.onstop = release

      if (recorder.state !== "inactive") recorder.stop()
      else release()
    },
  }
}

async function openMicrophone() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    })
  } catch (error) {
    // NotAllowedError when the owner or the system refused, NotFoundError when there is no microphone.
    throw new MicrophoneError(error instanceof Error ? error.name : "microphone")
  }
}
