export type FacingMode = 'environment' | 'user';

type ImageCaptureLike = {
  takePhoto: () => Promise<Blob>;
};

function imageCaptureFor(track: MediaStreamTrack): ImageCaptureLike | null {
  const ctor = (window as unknown as { ImageCapture?: new (t: MediaStreamTrack) => ImageCaptureLike })
    .ImageCapture;
  if (!ctor) return null;
  try {
    return new ctor(track);
  } catch {
    return null;
  }
}

export function stopMediaStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

/** Prefer the still from the sensor. Canvas copies the preview only if ImageCapture is missing. */
export async function captureStillFile(
  video: HTMLVideoElement,
  stream: MediaStream | null,
): Promise<File> {
  const track = stream?.getVideoTracks()[0];
  if (track) {
    const capture = imageCaptureFor(track);
    if (capture) {
      try {
        const blob = await capture.takePhoto();
        const type = blob.type || 'image/jpeg';
        const ext = type.includes('png') ? 'png' : 'jpg';
        return new File([blob], `scan-${Date.now()}.${ext}`, { type });
      } catch {
        /* fall through to the preview frame */
      }
    }
  }
  if (video.videoWidth === 0 || video.videoHeight === 0) {
    throw new Error('Camera is not ready yet.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not snapshot the camera preview.');
  ctx.drawImage(video, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((next) => {
      if (next) resolve(next);
      else reject(new Error('Could not encode the camera still.'));
    }, 'image/jpeg', 0.95);
  });
  return new File([blob], `scan-${Date.now()}.jpg`, { type: 'image/jpeg' });
}

export async function openCameraStream(mode: FacingMode): Promise<MediaStream> {
  const base: MediaStreamConstraints = {
    audio: false,
    video: {
      facingMode: { ideal: mode },
      width: { ideal: 4096 },
      height: { ideal: 4096 },
    },
  };
  try {
    return await navigator.mediaDevices.getUserMedia(base);
  } catch {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((device) => device.kind === 'videoinput');
    if (cameras.length === 0) throw new Error('No camera found.');
    const picked =
      mode === 'environment' ? cameras[cameras.length - 1] : cameras[0];
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        deviceId: { exact: picked.deviceId },
        width: { ideal: 4096 },
        height: { ideal: 4096 },
      },
    });
  }
}

export function trackSupportsTorch(track: MediaStreamTrack | undefined): boolean {
  if (!track || typeof track.getCapabilities !== 'function') return false;
  const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
  return caps.torch === true;
}

export async function setTrackTorch(track: MediaStreamTrack, on: boolean): Promise<void> {
  await track.applyConstraints({
    advanced: [{ torch: on } as unknown as MediaTrackConstraintSet],
  });
}
