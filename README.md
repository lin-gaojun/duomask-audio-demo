# DuoMask speech enhancement listening demo

[Open the listening page](https://lin-gaojun.github.io/duomask-audio-demo/)

Compare SC-GTCRN, DC-GTCRN, DuoMask-GT and DuoMask-UL on the same two-microphone room recordings. DuoMask-GT and DuoMask-UL share a GTCRN two-channel branch and use a GTCRN or UL-UNAS single-channel reference branch, respectively. Both DuoMask models were trained from scratch.

## Listen and compare

The page opens on recording 19 at 0 dB and 4.3°. Use the short A → B button to play the same 1.2 seconds twice. In this example, listen for background sound during the pause from 1.34 to 1.86 seconds of the original recording. Choose Clean or Noisy as A to view the reference next to any model. Drag on a full-recording spectrogram to zoom both tracks to the same time and frequency range.

All tracks share the Clean spectrogram peak and the same colour scale. Optional level matching uses a fixed gain for each track during A/B playback. WAV downloads preserve the original PCM samples. Chinese and English controls are available.

## Recordings and scores

The gallery contains 30 ten-second recordings at 16 kHz. The 0–15° group has three examples at each of −5, 0, +5, +10 and +15 dB. Each of the other four angle groups and the independent test set has one example at −5, +5 and +15 dB. For the small-angle examples, the comparison between SC-GTCRN, DC-GTCRN and Clean determined the excerpts before the DuoMask outputs were included.

Recording and excerpt scores appear separately. The condition means use the complete test subsets. Each angle subset contains 1,000 recordings, and the independent set contains 2,000 recordings.

## Source audio

Speech and noise excerpts come from the Microsoft Deep Noise Suppression Challenge 3 collection and its contributing datasets. The recordings here use ten-second source windows, simulated room responses, additive mixing and model enhancement. Clean is the early-reflection target at the reference microphone. Noisy is the mixture at the first microphone. The source clip IDs are listed under “Recordings and evaluation setup” for each example. Source recordings retain their original terms. [DNS Challenge 3 dataset credits and licenses](https://github.com/microsoft/DNS-Challenge/blob/master/README-DNS3.md#dataset-licenses)
