/**
 * SmartWill India — Rest-of-India (Non-Goa/Daman/Diu) Factual Self-Declaration
 *
 * Shared pure-JS domain module used identically across:
 *  - Client Step 1 UI & i18n (en / te / hi)
 *  - Draft preview (js/render/draftPreview.js)
 *  - Server legal evaluation (api/evaluate-legal.js & js/legal/goaJurisdiction.js)
 *  - Checkout eligibility & PDF issuance (api/create-order.js, api/generate-pdf.js, js/services/pdfEnglish.js)
 *
 * India Post PIN Directory Citations (Official Postal Routing):
 *  - Goa: 403001 - 403806 (entire 403xxx series under Maharashtra Circle;
 *    e.g., 403001 Panaji, 403601 Margao, 403507 Mapusa, 403802 Vasco da Gama, 403401 Ponda).
 *  - Daman (Daman District, Gujarat Circle): 396210, 396215, 396220 ONLY
 *    (other 396xxx PINs such as 396001 belong to Valsad/Navsari/DNH in Gujarat and are NOT Daman).
 *  - Diu (Diu District, Gujarat Circle / Junagadh Division): 362520, 362540, 362570 ONLY
 *    (other 362xxx PINs such as 362001 belong to Junagadh/Gir Somnath in Gujarat and are NOT Diu).
 */

export const ROI_SELF_DECL_VERSION = 'ROI_SELF_DECL_V1';
export const ROI_SELF_DECL_ANSWER_VALUES = Object.freeze(['NO', 'YES', 'UNSURE']);

export const INDIA_POST_GOA_DAMAN_DIU_SOURCE =
  'India Post Official PIN Code Directory: Goa 403xxx (403001-403806); Daman 396210, 396215, 396220; Diu 362520, 362540, 362570.';

export const GOA_PIN_REGEX = /\b403\d{3}\b/;
export const DAMAN_PIN_CODES = Object.freeze(['396210', '396215', '396220']);
export const DIU_PIN_CODES = Object.freeze(['362520', '362540', '362570']);
const DAMAN_PIN_SET = new Set(DAMAN_PIN_CODES);
const DIU_PIN_SET = new Set(DIU_PIN_CODES);
const SIX_DIGIT_PIN_GLOBAL_RE = /\b[1-9]\d{5}\b/g;

// Strict whole-word boundaries so non-Goa names (e.g. "Goalpara", "Andaman", "Medium", "Sodium") never false-trigger.
export const GOA_WORD_REGEX =
  /\b(?:goa|goan|margao|madgaon|panaji|panjim|vasco(?:\s+da\s+gama)?|mapusa|ponda|mormugao|quepem|bicholim|canacona|curchorem|pernem|sanguem|sanquelim|valpoi|calangute|dabolim)\b/i;
export const DAMAN_DIU_WORD_REGEX =
  /\b(?:daman|diu|nani\s+daman|moti\s+daman|ghoghla|vanakbara|wanakbara)\b/i;
export const GOA_DAMAN_DIU_WORD_REGEX =
  /\b(?:goa|goan|salcete|bardez|tiswadi|sattari|dharbandora|candolim|anjuna|colva|benaulim|porvorim|cortalim|aldona|siolim|margao|madgaon|panaji|panjim|vasco(?:\s+da\s+gama)?|mapusa|ponda|mormugao|quepem|bicholim|canacona|curchorem|pernem|sanguem|sanquelim|valpoi|calangute|dabolim|daman|diu|nani\s+daman|moti\s+daman|ghoghla|vanakbara|wanakbara)\b/i;

// Names in Hindi, Telugu and Portuguese script. \b only works for ASCII letters.
export const GOA_DAMAN_DIU_NATIVE_REGEX =
  /(?<![\p{L}\p{M}])(?:गोवा|गोआ|पणजी|दमन|दीव|గోవా|పనాజీ|దమన్|దీవ్|Damão|Goa’s)(?![\p{L}\p{M}])/iu;

export const ROI_SELF_DECL_QUESTIONS = Object.freeze([
  Object.freeze({
    id: 'bornInGoaDamanDiu',
    labels: Object.freeze({
      en: 'Were you, or either of your parents, born in Goa, Daman, or Diu?',
      te: 'మీరు లేదా మీ తల్లిదండ్రులలో ఎవరైనా గోవా, డామన్ లేదా డయ్యూలో జన్మించారా?',
      hi: 'क्या आपका या आपके माता-पिता में से किसी का जन्म गोवा, दमन या दीव में हुआ था?'
    })
  }),
  Object.freeze({
    id: 'livedPermanentlyInGoaDamanDiu',
    labels: Object.freeze({
      en: 'Have you, or either of your parents, ever lived permanently in Goa, Daman, or Diu?',
      te: 'మీరు లేదా మీ తల్లిదండ్రులలో ఎవరైనా ఎప్పుడైనా గోవా, డామన్ లేదా డయ్యూలో శాశ్వతంగా నివసించారా?',
      hi: 'क्या आप या आपके माता-पिता में से कोई कभी गोवा, दमन या दीव में स्थायी रूप से रहे हैं?'
    })
  }),
  Object.freeze({
    id: 'ancestorsUnderPortugueseLaw',
    labels: Object.freeze({
      en: 'Were your parents or ancestors governed by Portuguese-time civil law in Goa, Daman, or Diu?',
      te: 'మీ తల్లిదండ్రులు లేదా పూర్వీకులు గోవా, డామన్ లేదా డయ్యూలో పోర్చుగీస్ కాలపు పౌర చట్టానికి లోబడి ఉన్నారా?',
      hi: 'क्या आपके माता-पिता या पूर्वज गोवा, दमन या दीव के पुर्तगाली-कालीन दीवानी कानून के अधीन थे?'
    })
  }),
  Object.freeze({
    id: 'isAdopted',
    labels: Object.freeze({
      en: 'Were you legally adopted?',
      te: 'మిమ్మల్ని చట్టబద్ధంగా దత్తత తీసుకున్నారా?',
      hi: 'क्या आपको कानूनी रूप से गोद लिया गया था?'
    })
  }),
  Object.freeze({
    id: 'marriedInOrToGoaDamanDiu',
    labels: Object.freeze({
      en: 'Were you married in Goa, Daman, or Diu, or married to a person from there?',
      te: 'మీ వివాహం గోవా, డామన్ లేదా డయ్యూలో జరిగిందా, లేదా అక్కడి వ్యక్తితో వివాహం జరిగిందా?',
      hi: 'क्या आपका विवाह गोवा, दमन या दीव में हुआ था, या वहाँ के किसी व्यक्ति से हुआ है?'
    })
  }),
  Object.freeze({
    id: 'hasPropertyInGoaDamanDiu',
    labels: Object.freeze({
      en: 'Do you own or claim any property or ancestral estate in Goa, Daman, or Diu?',
      te: 'గోవా, డామన్ లేదా డయ్యూలో మీకు ఏదైనా ఆస్తి లేదా పూర్వీకుల ఆస్తి హక్కు ఉందా?',
      hi: 'क्या गोवा, दमन या दीव में आपकी कोई संपत्ति या पैतृक संपत्ति पर दावा है?'
    })
  })
]);

export const ROI_SELF_DECL_UI_TEXT = Object.freeze({
  en: Object.freeze({
    title: 'Goa, Daman & Diu Connection Check (Self-Declaration)',
    subtitle: 'Answer all 6 factual questions accurately. Nothing is pre-selected. If any answer is Yes, Not sure, or left blank, standard verification continues to apply.',
    no: 'No',
    yes: 'Yes',
    unsure: 'Not sure',
    acknowledgment: 'I confirm that all 6 factual statements above are true to the best of my knowledge, and I understand I must re-confirm if any personal, address, or property detail changes.',
    prePaymentWarning: 'Notice: Rest-of-India eligibility is based on your own factual declaration and has not been independently verified against civil or domicile records. If any link to Goa, Daman, or Diu exists, a different local succession law may apply to your estate.',
    blockedNotice: 'A Yes, Not sure, or Goa/Daman/Diu link requires standard documentary review before a Rest-of-India Will can proceed.',
    readyNotice: 'All 6 questions answered "No". Please confirm the final acknowledgement on Step 5 (Review).',
    incompleteNotice: 'Complete all 6 questions above. Final confirmation is collected on Step 5 (Review).',
    lockedTopNotice: 'Locked: A Goa, Daman, or Diu address/PIN or connection was detected, so these options are intentionally disabled and cannot be bypassed with "No". Update your address/PIN above if entered in error.',
    finalConfirmationSuffix: 'Final Confirmation',
    confirmedStatus: 'Self-declaration confirmed for current Will details.',
    invalidatedNotice: 'Your personal, address, or asset details changed after your previous confirmation, so the acknowledgement was unticked. Please verify your details and tick the box below to re-confirm.',
    reviewStep1Link: 'Review answers on Step 1',
    reviewStep1BlockedLink: 'Review Step 1',
    clearBtn: 'Clear answers',
    additionalMeta: Object.freeze({
      title: 'Additional legal particulars',
      help: 'Place of birth is required to determine the governing succession law. The additional parentage, occupation and marital particulars are required for the Goa Section 333 document when Goa succession law applies.',
      pob: 'Place of birth',
      motherName: "Mother's full legal name",
      occupation: 'Occupation',
      maritalStatus: 'Marital status',
      maritalPlaceholder: 'Select marital status',
      maritalSingle: 'Single / Never married',
      maritalMarried: 'Married',
      maritalWidowed: 'Widowed',
      maritalDivorced: 'Divorced',
      maritalSeparated: 'Separated',
      ageLabel: "Age on today's date",
      ageHelp: 'Calculated from your date of birth; do not enter an estimated age.'
    })
  }),
  te: Object.freeze({
    title: 'గోవా, డామన్ & డయ్యూ సంబంధం తనిఖీ (స్వీయ ప్రకటన)',
    subtitle: 'ఈ 6 వాస్తవ ప్రశ్నలకు సరిగ్గా సమాధానం ఇవ్వండి. ముందుగా ఏదీ ఎంచుకోబడదు. ఏదైనా సమాధానం "అవును", "తెలియదు" లేదా ఖాళీగా ఉంటే, సాధారణ పత్ర ధృవీకరణ వర్తిస్తుంది.',
    no: 'కాదు',
    yes: 'అవును',
    unsure: 'తెలియదు',
    acknowledgment: 'పైన ఇచ్చిన 6 వాస్తవ వివరాలు నాకు తెలిసినంతవరకు సత్యమని ధృవీకరిస్తున్నాను మరియు వ్యక్తిగత, చిరునామా లేదా ఆస్తి వివరాలు మారితే మళ్లీ నిర్ధారిస్తానని అర్థం చేసుకున్నాను.',
    prePaymentWarning: 'గమనిక: గోవా, డామన్ లేదా డయ్యూ వెలుపల ఉన్న విల్ అర్హత కేవలం మీ స్వీయ వాస్తవ ప్రకటనపై ఆధారపడి ఉంది మరియు పౌర లేదా నివాస రికార్డులతో స్వతంత్రంగా ధృవీకరించబడలేదు. గోవా, డామన్ లేదా డయ్యూతో ఏదైనా సంబంధం ఉంటే, మీ ఆస్తికి వేరే స్థానిక వారసత్వ చట్టం వర్తించవచ్చు.',
    blockedNotice: '"అవును", "తెలియదు" లేదా గోవా/డామన్/డయ్యూ సూచన ఉంటే తదుపరి చట్టపరమైన ధృవీకరణ అవసరం.',
    readyNotice: 'అన్ని 6 ప్రశ్నలకు "కాదు" అని సమాధానం ఇచ్చారు. దయచేసి Step 5 (సమీక్ష) లో తుది నిర్ధారణను టిక్ చేయండి.',
    incompleteNotice: 'పైన ఉన్న అన్ని 6 ప్రశ్నలకు సమాధానం ఇవ్వండి. తుది నిర్ధారణ Step 5 (సమీక్ష) లో సేకరించబడుతుంది.',
    lockedTopNotice: 'లాక్ చేయబడింది: గోవా, డామన్ లేదా డయ్యూ చిరునామా/పిన్ లేదా సూచన గుర్తించబడినందున, "కాదు" అని ఎంచుకుని బైపాస్ చేయకుండా ఈ ఎంపికలు ఉద్దేశపూర్వకంగా నిలిపివేయబడ్డాయి. పొరపాటుగా నమోదు చేసి ఉంటే పైన చిరునామా/పిన్ మార్చండి.',
    finalConfirmationSuffix: 'తుది నిర్ధారణ',
    confirmedStatus: 'ప్రస్తుత వీలునామా వివరాలకు స్వీయ ప్రకటన నిర్ధారించబడింది.',
    invalidatedNotice: 'మీ మునుపటి నిర్ధారణ తర్వాత వ్యక్తిగత, చిరునామా లేదా ఆస్తి వివరాలు మారాయి, అందువల్ల నిర్ధారణ టిక్ తీసివేయబడింది. దయచేసి వివరాలను పరిశీలించి మళ్లీ టిక్ చేయండి.',
    reviewStep1Link: 'Step 1 లో సమాధానాలు చూడండి',
    reviewStep1BlockedLink: 'Step 1 చూడండి',
    clearBtn: 'సమాధానాలు క్లియర్ చేయండి',
    additionalMeta: Object.freeze({
      title: 'అదనపు చట్టపరమైన వివరాలు',
      help: 'వర్తించే వారసత్వ చట్టాన్ని నిర్ధారించడానికి జన్మస్థలం అవసరం. గోవా వారసత్వ చట్టం వర్తిస్తే తల్లిదండ్రులు, వృత్తి మరియు వివాహ వివరాలు గోవా సెక్షన్ 333 పత్రానికి అవసరం.',
      pob: 'జన్మస్థలం',
      motherName: 'తల్లి పూర్తి చట్టపరమైన పేరు',
      occupation: 'వృత్తి',
      maritalStatus: 'వైవాహిక స్థితి',
      maritalPlaceholder: 'వైవాహిక స్థితిని ఎంచుకోండి',
      maritalSingle: 'అవివాహితులు',
      maritalMarried: 'వివాహితులు',
      maritalWidowed: 'వితంతువు / భార్యను కోల్పోయినవారు',
      maritalDivorced: 'విడాకులు పొందినవారు',
      maritalSeparated: 'వేరుగా ఉంటున్నారు',
      ageLabel: 'నేటి తేదీ నాటి వయస్సు',
      ageHelp: 'మీ పుట్టిన తేదీ నుండి లెక్కించబడింది; అంచనా వయస్సు నమోదు చేయవద్దు.'
    })
  }),
  hi: Object.freeze({
    title: 'गोवा, दमन और दीव संबंध जांच (स्व-घोषणा)',
    subtitle: 'इन सभी 6 तथ्यात्मक प्रश्नों के सही उत्तर दें। कुछ भी पहले से चयनित नहीं है। यदि कोई उत्तर "हाँ", "पता नहीं" या खाली है, तो मानक दस्तावेज़ सत्यापन लागू रहेगा।',
    no: 'नहीं',
    yes: 'हाँ',
    unsure: 'पता नहीं',
    acknowledgment: 'मैं पुष्टि करता/करती हूँ कि ऊपर दिए गए सभी 6 तथ्यात्मक विवरण मेरी जानकारी के अनुसार सत्य हैं, और यदि कोई व्यक्तिगत, पता या संपत्ति विवरण बदलता है तो मैं पुनः पुष्टि करूँगा/करूँगी।',
    prePaymentWarning: 'सूचना: गोवा, दमन या दीव के बाहर की पात्रता केवल आपकी तथ्यात्मक स्व-घोषणा पर आधारित है और नागरिक या अधिवास अभिलेखों से स्वतंत्र रूप से सत्यापित नहीं की गई है। यदि गोवा, दमन या दीव से कोई संबंध है, तो आपकी संपत्ति पर भिन्न स्थानीय उत्तराधिकार कानून लागू हो सकता है।',
    blockedNotice: 'यदि किसी प्रश्न का उत्तर "हाँ", "पता नहीं" है या गोवा/दमन/दीव का कोई संकेत पाया जाता है, तो मानक सत्यापन आवश्यक होगा।',
    readyNotice: 'सभी 6 प्रश्नों का उत्तर "नहीं" दिया गया है। कृपया Step 5 (समीक्षा) पर अंतिम पुष्टि करें।',
    incompleteNotice: 'कृपया ऊपर दिए गए सभी 6 प्रश्नों के उत्तर दें। अंतिम पुष्टि Step 5 (समीक्षा) पर ली जाती है।',
    lockedTopNotice: 'लॉक किया गया: गोवा, दमन या दीव का पता/पिन या संकेत पाया गया है, इसलिए इन विकल्पों को जानबूझकर अक्षम रखा गया है ताकि इन्हें "नहीं" चुनकर बायपास न किया जा सके। यदि गलती से दर्ज किया है तो ऊपर पता/पिन बदलें।',
    finalConfirmationSuffix: 'अंतिम पुष्टि',
    confirmedStatus: 'वर्तमान वसीयत विवरण के लिए स्व-घोषणा की पुष्टि हो चुकी है।',
    invalidatedNotice: 'आपकी पिछली पुष्टि के बाद व्यक्तिगत, पता या संपत्ति विवरण बदल गया है, इसलिए पुष्टि का निशान हटा दिया गया है। कृपया विवरण जांचें और पुनः पुष्टि करें।',
    reviewStep1Link: 'Step 1 पर उत्तर जांचें',
    reviewStep1BlockedLink: 'Step 1 देखें',
    clearBtn: 'उत्तर साफ़ करें',
    additionalMeta: Object.freeze({
      title: 'अतिरिक्त कानूनी विवरण',
      help: 'लागू उत्तराधिकार कानून निर्धारित करने के लिए जन्म स्थान आवश्यक है। गोवा उत्तराधिकार कानून लागू होने पर माता-पिता, व्यवसाय और वैवाहिक विवरण गोवा धारा 333 दस्तावेज़ के लिए आवश्यक हैं।',
      pob: 'जन्म स्थान',
      motherName: 'माता का पूरा कानूनी नाम',
      occupation: 'व्यवसाय',
      maritalStatus: 'वैवाहिक स्थिति',
      maritalPlaceholder: 'वैवाहिक स्थिति चुनें',
      maritalSingle: 'अविवाहित',
      maritalMarried: 'विवाहित',
      maritalWidowed: 'विधवा / विधुर',
      maritalDivorced: 'तलाकशुदा',
      maritalSeparated: 'अलग रह रहे हैं',
      ageLabel: 'आज की तिथि पर आयु',
      ageHelp: 'आपकी जन्म तिथि से गणना की गई है; अनुमानित आयु दर्ज न करें।'
    })
  })
});

export const CANONICAL_ROI_SELF_DECL_TEXT =
  'I confirm as a matter of fact that neither I nor either of my parents was born in Goa, Daman, or Diu; ' +
  'neither I nor either of my parents has ever lived permanently in Goa, Daman, or Diu; ' +
  'my parents and ancestors were not governed by Portuguese-time civil law in Goa, Daman, or Diu; ' +
  'I was not legally adopted; I was not married in Goa, Daman, or Diu, nor married to a person from there; ' +
  'and I do not own or claim any property in Goa, Daman, or Diu.';

/**
 * DRAFT — FOR LAWYER REVIEW ONLY.
 * Exact wording inserted as a factual recital in the Rest-of-India English PDF when cleared
 * via ROI self-declaration. Contains NO "unverified / another law may apply" disclaimer
 * (that notice is shown on screen before payment only) and invents NO statutory Act number.
 */
export const DRAFT_ROI_SELF_DECL_PDF_RECITAL =
  CANONICAL_ROI_SELF_DECL_TEXT +
  ' Recorded by the Testator on {SIGNED_DATE} (Accepted Language: {LANGUAGE_LABEL}, Declaration Version: {TEXT_VERSION}).';

const LANGUAGE_LABELS_EN = Object.freeze({
  en: 'English',
  te: 'Telugu',
  hi: 'Hindi'
});

/**
 * Pure-JS synchronous SHA-256 hex digest (works identically in browser & Node without node:crypto).
 */
export function sha256HexSync(input) {
  const utf8 = unescape(encodeURIComponent(String(input ?? '')));
  const words = [];
  for (let i = 0; i < utf8.length; i++) {
    words[i >> 2] |= (utf8.charCodeAt(i) & 0xff) << (24 - (i % 4) * 8);
  }
  const bitLen = utf8.length * 8;
  words[bitLen >> 5] |= 0x80 << (24 - (bitLen % 32));
  words[(((bitLen + 64) >> 9) << 4) + 15] = bitLen;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const W = new Array(64);

  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  for (let i = 0; i < words.length; i += 16) {
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      if (t < 16) {
        W[t] = words[i + t] | 0;
      } else {
        const s0 = rotr(7, W[t - 15]) ^ rotr(18, W[t - 15]) ^ (W[t - 15] >>> 3);
        const s1 = rotr(17, W[t - 2]) ^ rotr(19, W[t - 2]) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
      }
      const ch = (e & f) ^ (~e & g);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const t1 = (h + S1 + ch + K[t] + W[t]) | 0;
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

export function buildLocalizedDeclarationString(language = 'en', textVersion = ROI_SELF_DECL_VERSION) {
  const lang = (language === 'te' || language === 'hi') ? language : 'en';
  const ui = ROI_SELF_DECL_UI_TEXT[lang];
  const qLines = ROI_SELF_DECL_QUESTIONS.map((q, idx) => `${idx + 1}. ${q.labels[lang]}`).join('\n');
  return `${textVersion}:${lang}\n${qLines}\nACK:${ui.acknowledgment}`;
}

export function computeLocalizedDeclarationHash(language = 'en', textVersion = ROI_SELF_DECL_VERSION) {
  return sha256HexSync(buildLocalizedDeclarationString(language, textVersion));
}

export function computeRoiContextFingerprint(personalOrWill = {}, fullWill = null) {
  const isWillObj = Boolean(
    personalOrWill &&
    typeof personalOrWill === 'object' &&
    !Array.isArray(personalOrWill) &&
    personalOrWill.personal &&
    typeof personalOrWill.personal === 'object'
  );
  const p = isWillObj ? personalOrWill.personal : (personalOrWill || {});
  const willObj = fullWill || (isWillObj ? personalOrWill : null);
  const norm = (v) => String(v ?? '').trim().toLowerCase();

  const assetsList = Array.isArray(willObj?.assets) ? willObj.assets : [];
  const assetLocs = assetsList.map((a) => {
    if (!a || typeof a !== 'object') return '';
    const d = a.details && typeof a.details === 'object' ? a.details : {};
    return [a.desc, d.locality, d.city, d.subRegistrarOffice, d.address, d.pincode].map(norm).join('|');
  });

  const payload = {
    fullName: norm(p.fullName),
    dob: norm(p.dob),
    pob: norm(p.pob || p.placeOfBirth),
    fatherPob: norm(p.fatherPob),
    motherPob: norm(p.motherPob),
    addressLine1: norm(p.addressLine1),
    addressLine2: norm(p.addressLine2),
    addressCity: norm(p.addressCity),
    addressState: norm(p.addressState),
    pincode: norm(p.addressPincode || p.pincode),
    executionPlace: norm(p.executionPlace || willObj?.executionPlace),
    maritalStatus: norm(p.maritalStatus || willObj?.familyStructure?.maritalStatus),
    isAdopted: p.isAdopted === true,
    hasGoaProperty: p.hasGoaProperty === true,
    hasGoaAncestryClaim: p.hasGoaAncestryClaim === true,
    isDamanOrDiuConnection: p.isDamanOrDiuConnection === true,
    parentsPortugueseRegime: p.parentsPortugueseRegime === true ? true : (p.parentsPortugueseRegime === false ? false : null),
    parentsCivilCode1867: p.parentsCivilCode1867 === true ? true : null,
    fatherPortugueseRegime: p.fatherPortugueseRegime === true ? true : null,
    motherPortugueseRegime: p.motherPortugueseRegime === true ? true : null,
    pre1961PortugueseRegime: p.pre1961PortugueseRegime === true,
    governedByCivilCode1867: p.governedByCivilCode1867 === true,
    marriageToGoanClaim: p.marriageToGoanClaim === true,
    tenYearResidencyClaim: p.tenYearResidencyClaim === true,
    assetLocs
  };
  return sha256HexSync(JSON.stringify(payload));
}

export function isGoaDamanDiuPin(rawPin) {
  const s = String(rawPin || '');
  // Accept "403001", "403 001" and "403-001".
  const matches = s.replace(/\b([1-9]\d{2})[ -](\d{3})\b/g, '$1$2').match(SIX_DIGIT_PIN_GLOBAL_RE);
  if (!matches) return null;
  for (const pin of matches) {
    if (GOA_PIN_REGEX.test(pin)) return { region: 'GOA', pin };
    if (DAMAN_PIN_SET.has(pin)) return { region: 'DAMAN', pin };
    if (DIU_PIN_SET.has(pin)) return { region: 'DIU', pin };
  }
  return null;
}

/**
 * Scans all relevant draft fields for whole-word Goa/Daman/Diu mentions, India Post PINs,
 * and statutory nexus flags/evidence records.
 */
export function detectGoaDamanDiuSignals(personalOrWill = {}, fullWill = null) {
  const isWillObj = Boolean(
    personalOrWill &&
    typeof personalOrWill === 'object' &&
    !Array.isArray(personalOrWill) &&
    personalOrWill.personal &&
    typeof personalOrWill.personal === 'object'
  );
  const p = isWillObj ? personalOrWill.personal : (personalOrWill || {});
  const willObj = fullWill || (isWillObj ? personalOrWill : null);
  const signals = [];

  const textTargets = [
    ['personal.pob', p.pob || p.placeOfBirth || ''],
    ['personal.fatherPob', p.fatherPob || ''],
    ['personal.motherPob', p.motherPob || ''],
    ['personal.address', `${p.addressLine1 || ''} ${p.addressLine2 || ''} ${p.addressCity || ''} ${p.addressState || ''} ${p.addressPincode || ''} ${p.pincode || ''}`],
    ['personal.executionPlace', p.executionPlace || ''],
    ['will.executionPlace', willObj?.executionPlace || '']
  ];

  // Walk EVERY string under assets and family details: a hand-written field list misses fields.
  const walk = (value, path) => {
    if (typeof value === 'string') textTargets.push([path, value]);
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`);
    }
  };
  walk(willObj?.assets, 'assets');
  walk(willObj?.familyStructure, 'familyStructure');

  for (const [field, val] of textTargets) {
    const str = String(val || '').normalize('NFC');
    if (!str.trim()) continue;
    const wordMatch = GOA_DAMAN_DIU_WORD_REGEX.exec(str) || GOA_DAMAN_DIU_NATIVE_REGEX.exec(str);
    if (wordMatch) {
      signals.push({ type: 'GEO_WORD', field, match: wordMatch[0] });
    }
    // PIN codes only in place fields, so a policy or account number cannot block a user.
    const isPlaceField = !/(policy|acc|client|folio|demat|phone|mobile|weight|value|amount|reg(istration)?no|registrationnumber|regnumber|id$)/i.test(field.split('.').pop());
    const pinHit = isPlaceField ? isGoaDamanDiuPin(str) : null;
    if (pinHit) {
      signals.push({ type: 'INDIA_POST_PIN', field, region: pinHit.region, pin: pinHit.pin });
    }
  }

  const boolFields = [
    'hasGoaAncestryClaim',
    'hasGoaProperty',
    'isDamanOrDiuConnection',
    'pre1961PortugueseRegime',
    'governedByCivilCode1867',
    'parentsPortugueseRegime',
    'parentsCivilCode1867',
    'fatherPortugueseRegime',
    'motherPortugueseRegime',
    'isAdopted',
    'unknownParentsOrNationality',
    'foreignParentsCitizenshipFulfilled',
    'citizenshipActSec3or4Fulfilled',
    'statutoryOptOutClauseC',
    'statutoryElectionClauseD',
    'statutoryElectionGoa',
    'tenYearResidencyClaim',
    'marriageToGoanClaim',
    'isConsularOrDiplomaticPosting',
    'isTemporaryMilitaryPosting',
    'isGovernmentPosting'
  ];
  for (const key of boolFields) {
    if (p[key] === true) {
      signals.push({ type: 'NEXUS_FLAG', field: `personal.${key}` });
    }
  }
  if (p.dob) {
    const bornBeforeDec1961 = new Date(p.dob) < new Date('1961-12-20');
    const pobStr = `${p.pob || p.placeOfBirth || ''}`;
    if (bornBeforeDec1961 && (GOA_DAMAN_DIU_WORD_REGEX.test(pobStr) || Boolean(isGoaDamanDiuPin(pobStr)))) {
      signals.push({ type: 'PRE_1961_GOA_BIRTH', field: 'personal.dob' });
    }
  }

  const jurEv = p.jurisdictionEvidence || {};
  const evidenceKeys = [
    'clauseAEvidence', 'clauseBEvidence', 'clauseCEvidence', 'clauseDEvidence',
    'clauseEEvidence', 'clauseFEvidence', 'clauseGEvidence', 'pre1961Evidence',
    'parentsCivilCodeEvidence', 'parentsRestOfIndiaEvidence', 'adoptionEvidence',
    'foundlingEvidence', 'citizenshipEvidence', 'postingEvidence',
    'electionEvidence', 'permanentResidenceEvidence'
  ];
  for (const ek of evidenceKeys) {
    if (p[ek] && typeof p[ek] === 'object') {
      signals.push({ type: 'GOA_EVIDENCE', field: `personal.${ek}` });
    }
  }
  if (jurEv && typeof jurEv === 'object' && Object.keys(jurEv).length > 0) {
    signals.push({ type: 'GOA_EVIDENCE', field: 'personal.jurisdictionEvidence' });
  }

  return { detected: signals.length > 0, signals };
}

export function validateRoiSelfDeclaration(personal = {}, { fullWill = null, requireServerStamp = false, expectedUid = null } = {}) {
  const decl = personal && typeof personal === 'object' ? personal.roiSelfDeclaration : null;
  if (!decl || typeof decl !== 'object' || Array.isArray(decl)) {
    return { valid: false, code: 'ERR_ROI_DECLARATION_MISSING', reason: 'Rest-of-India factual self-declaration has not been completed.' };
  }

  const geoCheck = detectGoaDamanDiuSignals(personal, fullWill);
  if (geoCheck.detected) {
    return {
      valid: false,
      code: 'ERR_GOA_DAMAN_DIU_SIGNAL_PRESENT',
      reason: `Goa, Daman, or Diu connection detected (${geoCheck.signals[0].field}); self-declaration cannot override statutory verification.`,
      signals: geoCheck.signals
    };
  }

  if (decl.acknowledged !== true) {
    return { valid: false, code: 'ERR_ROI_DECLARATION_NOT_ACKNOWLEDGED', reason: 'Factual self-declaration confirmation checkbox must be explicitly checked.' };
  }
  const version = String(decl.version || '').trim();
  const textVersion = String(decl.textVersion || version).trim();
  if (version !== ROI_SELF_DECL_VERSION || textVersion !== ROI_SELF_DECL_VERSION) {
    return { valid: false, code: 'ERR_ROI_DECLARATION_VERSION_INVALID', reason: 'Self-declaration version does not match current supported text version.' };
  }
  if (decl.language !== 'en' && decl.language !== 'te' && decl.language !== 'hi') {
    return { valid: false, code: 'ERR_ROI_DECLARATION_LANGUAGE_INVALID', reason: 'Accepted declaration language (en, te, or hi) must be recorded.' };
  }

  const answers = decl.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return { valid: false, code: 'ERR_ROI_DECLARATION_INCOMPLETE', reason: 'All 6 factual self-declaration questions must be answered.' };
  }
  for (const q of ROI_SELF_DECL_QUESTIONS) {
    const val = answers[q.id];
    if (val === 'YES' || val === 'UNSURE') {
      return { valid: false, code: 'ERR_ROI_DECLARATION_AFFIRMATIVE_OR_UNSURE', reason: `Answer '${val}' to '${q.id}' requires standard documentary jurisdiction verification.` };
    }
    if (val !== 'NO') {
      return { valid: false, code: 'ERR_ROI_DECLARATION_INCOMPLETE', reason: `Question '${q.id}' is blank or invalid; all 6 factual questions require explicit confirmation.` };
    }
  }

  const expectedLocalizedHash = computeLocalizedDeclarationHash(decl.language, textVersion);
  if (typeof decl.localizedTextHash !== 'string' || decl.localizedTextHash !== expectedLocalizedHash) {
    return { valid: false, code: 'ERR_ROI_DECLARATION_TEXT_MISMATCH', reason: 'Recorded declaration text hash does not match accepted language/version.' };
  }

  const expectedFingerprint = computeRoiContextFingerprint(personal, fullWill);
  if (typeof decl.contextFingerprint !== 'string' || decl.contextFingerprint !== expectedFingerprint) {
    return { valid: false, code: 'ERR_ROI_DECLARATION_STALE', reason: 'Personal, address, or asset details changed after signing the factual self-declaration. Please review and re-confirm.' };
  }

  if (requireServerStamp) {
    if (typeof decl.signedByUid !== 'string' || !decl.signedByUid.trim()) {
      return { valid: false, code: 'ERR_ROI_DECLARATION_UNSTAMPED', reason: 'Server-verified declarant UID is required.' };
    }
    if (expectedUid && decl.signedByUid.trim() !== String(expectedUid).trim()) {
      return { valid: false, code: 'ERR_ROI_DECLARATION_UID_MISMATCH', reason: 'Self-declaration signer does not match authenticated testator account.' };
    }
    if (typeof decl.signedAt !== 'string' || Number.isNaN(Date.parse(decl.signedAt))) {
      return { valid: false, code: 'ERR_ROI_DECLARATION_UNSTAMPED', reason: 'Valid server declaration timestamp is required.' };
    }
    if (decl.declarationText !== CANONICAL_ROI_SELF_DECL_TEXT) {
      return { valid: false, code: 'ERR_ROI_DECLARATION_UNSTAMPED', reason: 'Server declaration text does not match canonical text.' };
    }
  }

  return { valid: true, code: null, reason: null, version: textVersion, language: decl.language };
}

export function isProductionRoiHost(hostname = (typeof window !== 'undefined' && window.location ? window.location.hostname : '')) {
  const host = String(hostname || '').trim().toLowerCase();
  return host === 'smartwill.in' ||
    host === 'www.smartwill.in' ||
    host === 'smartwill-india.web.app' ||
    host === 'smartwill-india.firebaseapp.com';
}

export function buildDraftPdfRoiRecitalParagraph(decl = {}) {
  const iso = typeof decl.signedAt === 'string' && decl.signedAt.trim() ? decl.signedAt.trim().slice(0, 10) : 'RECORDED';
  const langLabel = LANGUAGE_LABELS_EN[decl.language] || 'English';
  const ver = typeof decl.textVersion === 'string' && decl.textVersion.trim() ? decl.textVersion.trim() : ROI_SELF_DECL_VERSION;
  return DRAFT_ROI_SELF_DECL_PDF_RECITAL
    .replace('{SIGNED_DATE}', iso)
    .replace('{LANGUAGE_LABEL}', langLabel)
    .replace('{TEXT_VERSION}', ver);
}

/**
 * Returns true strictly when all 6 factual ROI self-declaration answers are explicitly 'NO'.
 */
export function areAllRoiAnswersNo(personal = {}) {
  const decl = personal && typeof personal === 'object' ? personal.roiSelfDeclaration : null;
  if (!decl || typeof decl !== 'object' || Array.isArray(decl)) return false;
  const answers = decl.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return false;
  return ROI_SELF_DECL_QUESTIONS.every((q) => answers[q.id] === 'NO');
}

/**
 * Pure validation helper for Will execution date & place on Step 5.
 * Rules:
 * - No default date: empty string fails.
 * - Valid strict calendar date YYYY-MM-DD.
 * - No future date relative to `todayStr` (local YYYY-MM-DD).
 * - Testator must be at least 18 years old on `willExecutionDate`.
 */
export function validateWillExecutionDetails(personal = {}, todayStr = null) {
  const p = personal && typeof personal === 'object' ? personal : {};
  const rawDate = String(p.willExecutionDate || '').trim();
  if (!rawDate) {
    return { ok: false, code: 'ERR_WILL_EXECUTION_DATE_REQUIRED', field: 'willExecutionDate', message: 'Will execution date is required.' };
  }
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDate);
  if (!isoMatch) {
    return { ok: false, code: 'ERR_WILL_EXECUTION_DATE_INVALID', field: 'willExecutionDate', message: 'Enter a valid Will execution date (YYYY-MM-DD).' };
  }
  const ey = Number(isoMatch[1]);
  const em = Number(isoMatch[2]);
  const ed = Number(isoMatch[3]);
  const execDateObj = new Date(Date.UTC(ey, em - 1, ed));
  if (
    execDateObj.getUTCFullYear() !== ey ||
    execDateObj.getUTCMonth() + 1 !== em ||
    execDateObj.getUTCDate() !== ed
  ) {
    return { ok: false, code: 'ERR_WILL_EXECUTION_DATE_INVALID', field: 'willExecutionDate', message: 'Enter a valid calendar date for Will execution.' };
  }

  let effectiveToday = typeof todayStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(todayStr) ? todayStr : null;
  if (!effectiveToday) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    effectiveToday = `${y}-${m}-${d}`;
  }
  if (rawDate > effectiveToday) {
    return { ok: false, code: 'ERR_WILL_EXECUTION_DATE_FUTURE', field: 'willExecutionDate', message: 'Will execution date cannot be in the future.' };
  }

  const rawDob = String(p.dob || '').trim();
  const dobMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDob);
  if (dobMatch) {
    const by = Number(dobMatch[1]);
    const bm = Number(dobMatch[2]);
    const bd = Number(dobMatch[3]);
    let ageOnExecDate = ey - by;
    if (em < bm || (em === bm && ed < bd)) {
      ageOnExecDate -= 1;
    }
    if (ageOnExecDate < 18) {
      return { ok: false, code: 'ERR_WILL_EXECUTION_UNDERAGE', field: 'willExecutionDate', message: 'You must be at least 18 years old on the Will execution date.' };
    }
  }

  return { ok: true, code: null, field: null, message: null };
}
