const cues = new Map([
  ["ritual-hello", [
    { offset: 0, frequency: 480, duration: .13, volume: .05 },
    { offset: .08, frequency: 605, duration: .14, volume: .028 },
  ]],
  ["ritual-grant", [
    { offset: 0, frequency: 650, duration: .12, volume: .05 },
    { offset: .095, frequency: 825, duration: .18, volume: .04 },
    { offset: .21, frequency: 1060, duration: .21, volume: .024 },
  ]],
  ["buy", [
    { offset: 0, frequency: 530, duration: .095, volume: .060 },
    { offset: .065, frequency: 790, duration: .12, volume: .040 },
  ]],
  ["skip", [
    { offset: 0, frequency: 370, duration: .09, volume: .038 },
    { offset: .05, frequency: 312, duration: .09, volume: .024 },
  ]],
  ["grass-nest", [
    { offset: 0, frequency: 440, duration: .11, volume: .045 },
    { offset: .075, frequency: 660, duration: .16, volume: .043 },
    { offset: .15, frequency: 880, duration: .17, volume: .029 },
  ]],
  ["wood-sign", [
    { offset: 0, frequency: 305, duration: .09, volume: .052 },
    { offset: .087, frequency: 615, duration: .16, volume: .041 },
  ]],
  ["visitor", [{ offset: 0, frequency: 575, duration: .13, volume: .046 }]],
  ["atlas", [
    { offset: 0, frequency: 523, duration: .10, volume: .042 },
    { offset: .07, frequency: 659, duration: .10, volume: .037 },
    { offset: .14, frequency: 784, duration: .15, volume: .034 },
  ]],
  ["step", [
    { offset: 0, frequency: 280, duration: 0.10, volume: 0.070 },
    { offset: 0.074, frequency: 347, duration: 0.08, volume: 0.034 },
  ]],
  ["rewind", [
    { offset: 0, frequency: 523.25, duration: 0.12, volume: 0.052 },
    { offset: 0.06, frequency: 440, duration: 0.13, volume: 0.058 },
    { offset: 0.12, frequency: 349.23, duration: 0.15, volume: 0.050 },
  ]],
  ["hatch", [
    { offset: 0, frequency: 392, duration: 0.12, volume: 0.052 },
    { offset: 0.056, frequency: 523.25, duration: 0.14, volume: 0.056 },
    { offset: 0.12, frequency: 659.25, duration: 0.18, volume: 0.047 },
  ]],
  ["stamp", [
    { offset: 0, frequency: 261.63, duration: 0.12, volume: 0.071 },
    { offset: 0.018, frequency: 392, duration: 0.16, volume: 0.041 },
  ]],
]);
const buffers = new Map();
let audioContext;
let activeCue;
let requestVersion = 0;

function createBuffer(context, score) {
  const rate = context.sampleRate;
  const duration = Math.max(...score.map((tone) => tone.offset + tone.duration));
  const buffer = context.createBuffer(1, Math.ceil((duration + 0.01) * rate), rate);
  const samples = buffer.getChannelData(0);
  for (const tone of score) {
    const first = Math.round(tone.offset * rate);
    const frames = Math.floor(tone.duration * rate);
    for (let frame = 0; frame < frames; frame++) {
      const time = frame / rate;
      const edge = Math.min(1, time / 0.008, (tone.duration - time) / 0.018);
      const envelope = edge * edge * (3 - 2 * edge) * Math.exp(-3.5 * time / tone.duration);
      const phase = 2 * Math.PI * tone.frequency * time;
      const overtone = Math.sin(phase * 2.64) * 0.23 * Math.exp(-45 * time);
      samples[first + frame] += tone.volume * envelope * (Math.sin(phase) + overtone);
    }
  }
  return buffer;
}

async function resume(context) {
  let timer;
  try {
    // A browser may leave resume pending until playback is permitted.
    await Promise.race([context.resume(), new Promise((resolve) => { timer = setTimeout(resolve, 300); })]);
  } finally {
    clearTimeout(timer);
  }
}

export function stopSound() {
  requestVersion++;
  if (!activeCue) return;
  const { context, output, source } = activeCue;
  activeCue = undefined;
  const now = context.currentTime;
  try {
    if (context.state !== "running") {
      output.disconnect();
      source.stop(now);
      return;
    }
    output.gain.setValueAtTime(1, now);
    output.gain.linearRampToValueAtTime(0, now + 0.008);
    source.stop(now + 0.008);
  } catch {
    output.disconnect();
  }
}

export async function playSound(cue) {
  const score = cues.get(cue);
  if (!score) return false;
  stopSound();
  const request = requestVersion;
  try {
    if (!audioContext || audioContext.state === "closed") {
      const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (typeof Context !== "function") return false;
      audioContext = new Context();
      buffers.clear();
    }
    const context = audioContext;
    if (context.state !== "running") await resume(context);
    if (request !== requestVersion || context.state !== "running") return false;
    if (!buffers.has(cue)) buffers.set(cue, createBuffer(context, score));
    const source = context.createBufferSource();
    const output = context.createGain();
    source.buffer = buffers.get(cue);
    source.connect(output);
    output.connect(context.destination);
    source.onended = () => {
      source.disconnect();
      output.disconnect();
      if (activeCue?.source === source) activeCue = undefined;
    };
    try { source.start(); }
    catch (error) {
      source.disconnect();
      output.disconnect();
      throw error;
    }
    activeCue = { context, output, source };
    return true;
  } catch {
    return false;
  }
}
