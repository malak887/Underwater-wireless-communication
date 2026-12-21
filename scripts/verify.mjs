import { thorpAlphaDbPerKm, transmissionLossDb, ambientNoiseDb, medwinSoundSpeedMps } from './sim_acoustic.mjs';
import { rfAlphaDbPerM } from './sim_rf.mjs';
import { opticalSnrDb, opticalReceivedPowerW } from './sim_optical.mjs';
import { bpskMod, bpskDemod, bfskMod, bfskDemod, ookMod, ookDemod, addAwgn, bitErrorRate, berBpskCoherent, berBfskNoncoherent, berOok } from './sim_comm.mjs';

function check(name, actual, expected, tolPct = 0.5) {
  const errPct = Math.abs((actual - expected) / expected) * 100;
  const ok = errPct <= tolPct;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  console.log(`      expected: ${expected}  actual: ${actual}  error: ${errPct.toFixed(6)}% (tol ${tolPct}%)`);
  return ok;
}

let allOk = true;

// 1. Thorp at 10 kHz
allOk = check('Thorp at 10 kHz (dB/km)', thorpAlphaDbPerKm(10), 1.187) && allOk;
// 2. TL at 10 kHz, 1 km
allOk = check('TL at 10 kHz, 1 km (dB)', transmissionLossDb(1000, 10), 46.19) && allOk;
// 3. Ambient noise at 10 kHz, s 0.5, w 5
allOk = check('Ambient noise at 10 kHz, s 0.5, w 5 (dB)', ambientNoiseDb(10, 0.5, 5), 46.09) && allOk;
// 4. Medwin, 15 C, 35 ppt, 10 m
allOk = check('Medwin 15C, 35ppt, 10m (m/s)', medwinSoundSpeedMps(15, 35, 10), 1506.96) && allOk;
// 5. RF sea water loss, 1 MHz
allOk = check('RF seawater loss 1 MHz (dB/m)', rfAlphaDbPerM(1e6, 4, 80), 34.50) && allOk;
// 6. RF sea water loss, 20 kHz
allOk = check('RF seawater loss 20 kHz (dB/m)', rfAlphaDbPerM(20e3, 4, 80), 4.881) && allOk;
// 7. Laser SNR, clear water, 10 m, B 10 MHz
{
  const pr = opticalReceivedPowerW({
    ptW: 6, etaT: 0.9, etaR: 0.9,
    apertureAreaM2: Math.PI * Math.pow(0.025, 2),
    distanceM: 10, fullBeamAngleDeg: 10, cosPsi: 1,
    cPerM: 0.151,
  });
  const snr = opticalSnrDb({
    prW: pr, responsivityAPerW: 0.4,
    backgroundPowerW: 1e-6, darkCurrentA: 1e-9,
    bandwidthHz: 10e6, loadResistanceOhm: 50, tempK: 293,
  });
  console.log(`      (intermediate Pr = ${pr} W)`);
  allOk = check('Laser SNR clear 10m B=10MHz (dB)', snr, 74.50) && allOk;
}

console.log('\n--- Demod no-noise exact recovery ---');
{
  const bits = Array.from({ length: 256 }, (_, i) => (i * 7 + 3) % 2);
  // BPSK
  const bpsk = bpskDemod(bpskMod(bits, 16), 16);
  const bpskOk = bitErrorRate(bits, bpsk) === 0;
  console.log(`${bpskOk ? 'PASS' : 'FAIL'}  BPSK coherent demod recovers bits exactly (no noise)`);
  allOk = bpskOk && allOk;

  // BFSK
  const fs = 48000;
  const spb = 48; // 1000 bps
  const f0 = 11000; const f1 = 13000; // spacing 2000 = 1/Tb (Tb=0.001)
  const bfskSig = bfskMod(bits, spb, f0, f1, fs);
  const bfsk = bfskDemod(bfskSig, spb, f0, f1, fs);
  const bfskOk = bitErrorRate(bits, bfsk) === 0;
  console.log(`${bfskOk ? 'PASS' : 'FAIL'}  BFSK noncoherent energy demod recovers bits exactly (no noise)`);
  allOk = bfskOk && allOk;

  // OOK
  const ook = ookDemod(ookMod(bits, 16), 16, 0.5);
  const ookOk = bitErrorRate(bits, ook) === 0;
  console.log(`${ookOk ? 'PASS' : 'FAIL'}  OOK threshold demod recovers bits exactly (no noise)`);
  allOk = ookOk && allOk;
}

console.log('\n--- BER vs theory sanity (AWGN) ---');
{
  const N = 20000;
  const bits = Array.from({ length: N }, (_, i) => ((i * 13 + 5) & 1));

  // BPSK: Eb/N0 = 6 dB => snr 3.981, theory Q(sqrt(2*snr)) ~ 0.002388
  const ebn0 = 3.981;
  const bpskClean = bpskMod(bits, 8); // amplitude 1 => Eb = 1 per sample*spb normalized
  // For +/-1 samples, average symbol energy per bit = 1. Noise variance per sample = N0/2; Eb/N0 = 1/(2*sigma^2) => sigma = sqrt(1/(2*EbN0))
  const sigmaBpsk = Math.sqrt(1 / (2 * ebn0));
  const bpskNoisy = addAwgn(bpskClean, sigmaBpsk, 42);
  const bpskBer = bitErrorRate(bits, bpskDemod(bpskNoisy, 8));
  const bpskTheory = berBpskCoherent(ebn0);
  const bpskClose = Math.abs(bpskBer - bpskTheory) < 0.003; // absolute tolerance for Monte Carlo
  console.log(`${bpskClose ? 'PASS' : 'FAIL'}  BPSK BER follows theory (sim=${bpskBer.toFixed(5)}, theory=${bpskTheory.toFixed(5)})`);
  allOk = bpskClose && allOk;

  // BFSK noncoherent
  const fs = 48000; const spb = 48; const f0 = 11000; const f1 = 13000;
  const bfskClean = bfskMod(bits, spb, f0, f1, fs); // amplitude 1 => Eb = spb/2 in sample units
  // Eb = A^2*Tb/2 = 1*spb/fs/2. N0 = 2*sigma^2 / fs? Better use Eb/N0 = (A^2/2)*spb/(sigma^2*?) 
  // For discrete: Es = sum s^2 = spb/2. Noise energy per sample = sigma^2. Eb/N0 = Es/(2*sigma^2? no).
  // Standard: Eb/N0_linear = (A^2 * Tb/2) / N0, and noise variance per real sample sigma^2 = N0*fs/2.
  // => sigma^2 = A^2*Tb*fs/(4*Eb/N0) = A^2*spb/(4*Eb/N0)
  const ebn0f = 8; // higher for stable noncoherent
  const sigmaBfsk = Math.sqrt((1 * spb) / (4 * ebn0f));
  const bfskNoisy = addAwgn(bfskClean, sigmaBfsk, 99);
  const bfskBer = bitErrorRate(bits, bfskDemod(bfskNoisy, spb, f0, f1, fs));
  const bfskTheory = berBfskNoncoherent(ebn0f);
  const bfskClose = Math.abs(bfskBer - bfskTheory) < 0.01;
  console.log(`${bfskClose ? 'PASS' : 'FAIL'}  BFSK noncoherent BER follows theory (sim=${bfskBer.toFixed(5)}, theory=${bfskTheory.toFixed(5)})`);
  allOk = bfskClose && allOk;

  // OOK: use electrical SNR = (A^2)/sigma^2 = 10 (~10dB) => theory Q(sqrt(10)/2)=Q(1.581)=0.0569
  const snrOok = 10;
  const ookClean = ookMod(bits, 16); // 0/1
  // signal amplitude A=1. noise sigma such that SNR_elec = A^2/sigma^2_per_sample_for_avg? 
  // After averaging spb samples: noise variance = sigma^2/spb. decision variable for bit1 is A + N(0,sigma^2/spb).
  // SNR = A^2 / (sigma^2/spb) = A^2*spb/sigma^2 => sigma = A*sqrt(spb/snrOok)
  const sigmaOok = Math.sqrt(16 / snrOok);
  const ookNoisy = addAwgn(ookClean, sigmaOok, 77);
  const ookBer = bitErrorRate(bits, ookDemod(ookNoisy, 16, 0.5));
  const ookTheory = berOok(snrOok);
  const ookClose = Math.abs(ookBer - ookTheory) < 0.01;
  console.log(`${ookClose ? 'PASS' : 'FAIL'}  OOK BER follows theory (sim=${ookBer.toFixed(5)}, theory=${ookTheory.toFixed(5)})`);
  allOk = ookClose && allOk;
}

console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'}`);
process.exit(allOk ? 0 : 1);
