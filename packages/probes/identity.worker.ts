self.postMessage({
  platform: navigator.platform,
  languages: Array.from(navigator.languages),
  userAgent: navigator.userAgent,
  hardwareConcurrency: navigator.hardwareConcurrency,
});
