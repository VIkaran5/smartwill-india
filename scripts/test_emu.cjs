throw new Error(
  'ERR_UNSAFE_LEGACY_EMULATOR_CALLER: scripts/test_emu.cjs references an external baseline directory and bypassed Firebase isolation. Use `npm run test:emu:wp42b` (routed through scripts/firebase-safe.cjs --target=dev).'
);
