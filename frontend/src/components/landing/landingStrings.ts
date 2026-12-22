/**
 * Landing copy. Imported only by LandingPage, so it stays in the lazy chunk
 * and out of the precached catalogs. guide.* used to live in en/hi/or.json;
 * those keys are gone. Hindi and Odia are drafts — NEEDS NATIVE SPEAKER REVIEW.
 */
export type LandingLocale = "en" | "hi" | "or";

export interface LandingCopy {
  problem: string;
  stepsTitle: string;
  steps: string[];
  guaranteesTitle: string;
  guarantees: string[];
  privacyTitle: string;
  privacyBody: string;
}

const COPY: Record<LandingLocale, LandingCopy> = {
  en: {
    problem:
      "Photograph crop damage within 72 hours for PMFBY evidence, even in a low-signal Odisha village.",
    stepsTitle: "How this works",
    steps: [
      "Record details & photos (works offline)",
      "Review & get your tamper-evident Evidence Packet",
      "Auto-syncs when signal returns + call 14447 within 72h",
    ],
    guaranteesTitle: "What you can count on",
    guarantees: [
      "Works offline. The report waits on this phone.",
      "EXIF GPS is stripped before upload.",
      "The server keeps a hash-chained audit trail.",
      "The PostGIS flood overlay is an officer tool, not a farmer verdict.",
    ],
    privacyTitle: "Where your data sits",
    privacyBody:
      "Until you send, everything stays in this browser on this phone. Sending uploads the report and photos to the project server. You can wipe this phone's copy from the Data tab.",
  },
  hi: {
    problem:
      "कम नेटवर्क वाले ओडिशा गाँव में भी 72 घंटे के अंदर फसल क्षति की तस्वीरें रखें। (NEEDS NATIVE SPEAKER REVIEW)",
    stepsTitle: "यह कैसे काम करता है (NEEDS NATIVE SPEAKER REVIEW)",
    steps: [
      "विवरण और तस्वीरें दर्ज करें (ऑफलाइन भी) (NEEDS NATIVE SPEAKER REVIEW)",
      "जाँचें और छेड़छाड़-रोधी साक्ष्य पैकेट पाएँ (NEEDS NATIVE SPEAKER REVIEW)",
      "नेटवर्क आने पर अपने आप भेजेगा + 72 घंटे में 14447 पर कॉल करें (NEEDS NATIVE SPEAKER REVIEW)",
    ],
    guaranteesTitle: "आप किस पर भरोसा कर सकते हैं (NEEDS NATIVE SPEAKER REVIEW)",
    guarantees: [
      "ऑफलाइन काम करता है। रिपोर्ट इस फोन पर रुकेगी। (NEEDS NATIVE SPEAKER REVIEW)",
      "भेजने से पहले EXIF GPS हटा दिया जाता है। (NEEDS NATIVE SPEAKER REVIEW)",
      "सर्वर हैश-चेन ऑडिट ट्रेल रखता है। (NEEDS NATIVE SPEAKER REVIEW)",
      "PostGIS बाढ़ परत अधिकारी का औजार है, किसान का फैसला नहीं। (NEEDS NATIVE SPEAKER REVIEW)",
    ],
    privacyTitle: "आपका डेटा कहाँ रहता है (NEEDS NATIVE SPEAKER REVIEW)",
    privacyBody:
      "भेजने तक सब कुछ इस फोन के ब्राउज़र में रहता है। भेजने पर रिपोर्ट और तस्वीरें प्रोजेक्ट सर्वर पर जाती हैं। Data टैब से इस फोन की प्रति मिटा सकते हैं। (NEEDS NATIVE SPEAKER REVIEW)",
  },
  or: {
    problem:
      "କମ୍ ନେଟୱାର୍କ ଥିବା ଓଡ଼ିଶା ଗାଁରେ ମଧ୍ୟ 72 ଘଣ୍ଟା ମଧ୍ୟରେ ଫସଲ କ୍ଷତିର ଫଟୋ ରଖନ୍ତୁ। (NEEDS NATIVE SPEAKER REVIEW)",
    stepsTitle: "ଏହା କିପରି କାମ କରେ (NEEDS NATIVE SPEAKER REVIEW)",
    steps: [
      "ବିବରଣୀ ଓ ଫଟୋ ଲେଖନ୍ତୁ (ଅଫଲାଇନ୍ ମଧ୍ୟ) (NEEDS NATIVE SPEAKER REVIEW)",
      "ଯାଞ୍ଚ କରନ୍ତୁ ଏବଂ ଟ୍ୟାମ୍ପର-ପ୍ରମାଣ ସାକ୍ଷ୍ୟ ପ୍ୟାକେଟ୍ ପାଆନ୍ତୁ (NEEDS NATIVE SPEAKER REVIEW)",
      "ନେଟୱାର୍କ ଆସିଲେ ନିଜେ ଯିବ + 72 ଘଣ୍ଟା ମଧ୍ୟରେ 14447 କୁ କଲ୍ କରନ୍ତୁ (NEEDS NATIVE SPEAKER REVIEW)",
    ],
    guaranteesTitle: "ଆପଣ କଣ ଉପରେ ଭରସା କରିପାରିବେ (NEEDS NATIVE SPEAKER REVIEW)",
    guarantees: [
      "ଅଫଲାଇନ୍ କାମ କରେ। ରିପୋର୍ଟ ଏହି ଫୋନରେ ଅପେକ୍ଷା କରିବ। (NEEDS NATIVE SPEAKER REVIEW)",
      "ପଠେଇବା ପୂର୍ବରୁ EXIF GPS ହଟାଯାଏ। (NEEDS NATIVE SPEAKER REVIEW)",
      "ସର୍ଭର ହ୍ୟାଶ-ଚେନ୍ ଅଡିଟ୍ ଟ୍ରେଲ୍ ରଖେ। (NEEDS NATIVE SPEAKER REVIEW)",
      "PostGIS ବନ୍ୟା ସ୍ତର ଅଧିକାରୀଙ୍କ ଉପକରଣ, ଚାଷୀଙ୍କ ରାୟ ନୁହେଁ। (NEEDS NATIVE SPEAKER REVIEW)",
    ],
    privacyTitle: "ଆପଣଙ୍କ ଡାଟା କେଉଁଠି ରହେ (NEEDS NATIVE SPEAKER REVIEW)",
    privacyBody:
      "ପଠେଇବା ପର୍ଯ୍ୟନ୍ତ ସବୁ ଏହି ଫୋନର ବ୍ରାଉଜରରେ ରହେ। ପଠେଇଲେ ରିପୋର୍ଟ ଓ ଫଟୋ ପ୍ରୋଜେକ୍ଟ ସର୍ଭରକୁ ଯାଏ। Data ଟ୍ୟାବରୁ ଏହି ଫୋନର କପି ଲିଭାଇ ପାରିବେ। (NEEDS NATIVE SPEAKER REVIEW)",
  },
};

export function landingCopy(locale: string): LandingCopy {
  return COPY[locale as LandingLocale] ?? COPY.en;
}
