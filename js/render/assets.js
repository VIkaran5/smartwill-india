/* Dynamic Asset List Renderer with Category-Specific Structured Fields
 * Fully bilingual/trilingual: English, Telugu (te), Hindi (hi)
 */
import { getState, updateState } from '../state/store.js';
import { escapeHTML } from '../utils/sanitizer.js';
import { formatIndianRupeeWords } from '../utils/formatters.js';

export function getCurrentLang() {
  const state = getState();
  const lang = (state && state.lang) || (typeof document !== 'undefined' && document.documentElement ? document.documentElement.lang : 'en') || 'en';
  if (lang === 'te' || lang === 'hi') return lang;
  return 'en';
}

export const ASSET_I18N = {
  en: {
    categoryLabel: 'Asset Category',
    estimatedValue: 'Estimated Value (₹)',
    approxHint: '(Approximate is fine)',
    willPreviewTag: '📜 Legal Will Preview:',
    fillDetailsAbove: 'Fill details above',
    removeAsset: 'Remove Asset',
    categories: {
      'Bank Account / FD': '🏦 Bank Account / FD',
      'Property / Land': '🏠 Property / Land',
      'Mutual Funds / Stocks': '📈 Mutual Funds / Stocks',
      'Gold / Jewelry': '✨ Gold / Jewelry',
      'Insurance Policy': '🛡️ Insurance Policy',
      'Vehicle': '🚗 Vehicle',
      'Other Asset': '💼 Other Asset'
    },
    bank: {
      bankName: 'Bank Name',
      bankNamePh: 'e.g. HDFC Bank, SBI',
      accType: 'Account Type',
      accTypes: {
        'Savings Account': 'Savings Account',
        'Fixed Deposit (FD)': 'Fixed Deposit (FD)',
        'Current Account': 'Current Account',
        'Recurring Deposit (RD)': 'Recurring Deposit (RD)'
      },
      last4: 'Last 4 Digits of A/C',
      last4Ph: 'e.g. 4589',
      branch: 'Branch / City',
      branchPh: 'e.g. Banjara Hills, Hyderabad'
    },
    property: {
      propType: 'Property Type',
      propTypes: {
        'Residential Flat / Apartment': 'Residential Flat / Apartment',
        'Independent House / Villa': 'Independent House / Villa',
        'Agricultural Land': 'Agricultural Land',
        'Plot / Open Land': 'Plot / Open Land',
        'Commercial Property / Shop': 'Commercial Property / Shop'
      },
      unitNo: 'Flat / House / Plot No.',
      unitNoPh: 'e.g. Flat 402, Plot 18',
      locality: 'Building / Layout / Locality',
      localityPh: 'e.g. Green View Apts, Gachibowli',
      city: 'City / District',
      cityPh: 'e.g. Hyderabad',
      surveyNo: 'Survey / Khasra / CTS / Khata No.',
      surveyNoPh: 'e.g. Survey No. 42/A, Khata 108',
      ownershipPercentage: 'Legal Ownership Percentage (%)',
      ownershipShare: 'Legacy ownership note (not used for calculation)',
      ownershipSharePh: 'e.g. 100% or 50% co-owned',
      titleDocType: 'Primary Title Document Type',
      registrationNumber: 'Registration / Document Number',
      subRegistrarOffice: 'Sub-Registrar Office',
      registrationDate: 'Registration Date'
    },
    mutualFunds: {
      platform: 'Broker / Platform Name',
      platformPh: 'e.g. Zerodha, Groww, CAMS, KFintech',
      clientId: 'Demat A/C / Client ID / Folio No.',
      clientIdPh: 'e.g. Client ID: AB1234 or Folio No.'
    },
    gold: {
      weight: 'Approximate Weight (Grams / Tolas)',
      weightPh: 'e.g. ~120 grams 22K Gold Jewelry',
      location: 'Custody Location / Bank Locker',
      locationPh: 'e.g. SBI Locker #14, Jubilee Hills or Home Safe'
    },
    insurance: {
      provider: 'Insurance Company',
      providerPh: 'e.g. HDFC Life, LIC of India',
      policyType: 'Policy Type',
      policyTypes: {
        'Term Life Insurance': 'Term Life Insurance',
        'Endowment / Money Back': 'Endowment / Money Back / Savings Plan (e.g. Jeevan Labh)',
        'ULIP / Market Linked': 'ULIP / Market Linked Plan',
        'Health Insurance': 'Health Insurance',
        'Other Policy': 'Other Insurance Policy'
      },
      policyNo: 'Policy Number',
      policyNoPh: 'e.g. Policy # 98765432'
    },
    vehicle: {
      vehicleType: 'Vehicle Type',
      vehicleTypes: {
        'Car / 4-Wheeler': 'Car / 4-Wheeler',
        'Bike / 2-Wheeler': 'Bike / 2-Wheeler',
        'Commercial Vehicle': 'Commercial Vehicle'
      },
      makeModel: 'Make & Model',
      makeModelPh: 'e.g. Hyundai Creta, Honda City',
      regNo: 'Registration Number',
      regNoPh: 'e.g. TS 09 EA 1234 / DL 01 AB 5678'
    },
    other: {
      title: 'Asset Title / Category',
      titlePh: 'e.g. EPF / Provident Fund, Business Equity, Art',
      details: 'Identifying Details / Number / Location',
      detailsPh: 'e.g. UAN: 100987654321, 25% Shares in XYZ Pvt Ltd'
    }
  },
  te: {
    categoryLabel: 'ఆస్తి వర్గం',
    estimatedValue: 'సుమారు విలువ (₹)',
    approxHint: '(సుమారుగా సరిపోతుంది)',
    willPreviewTag: '📜 వీలునామాలో ఎలా వస్తుంది:',
    fillDetailsAbove: 'వివరాలు పూరించండి',
    removeAsset: 'తొలగించండి',
    categories: {
      'Bank Account / FD': '🏦 బ్యాంక్ ఖాతా / FD',
      'Property / Land': '🏠 ఆస్తి / స్థలం',
      'Mutual Funds / Stocks': '📈 మ్యూచువల్ ఫండ్స్ / డీమ్యాట్',
      'Gold / Jewelry': '✨ బంగారం / ఆభరణాలు',
      'Insurance Policy': '🛡️ ఇన్సూరెన్స్ పాలసీ',
      'Vehicle': '🚗 వాహనం',
      'Other Asset': '💼 ఇతర ఆస్తులు'
    },
    bank: {
      bankName: 'బ్యాంక్ పేరు',
      bankNamePh: 'ఉదా: SBI, HDFC',
      accType: 'ఖాతా రకం',
      accTypes: {
        'Savings Account': 'సేవింగ్స్ ఖాతా',
        'Fixed Deposit (FD)': 'ఫిక్స్‌డ్ డిపాజిట్ (FD)',
        'Current Account': 'కరెంట్ ఖాతా',
        'Recurring Deposit (RD)': 'రికరింగ్ డిపాజిట్ (RD)'
      },
      last4: 'ఖాతా చివరి 4 అంకెలు',
      last4Ph: 'ఉదా: 4589',
      branch: 'బ్రాంచ్ / నగరం',
      branchPh: 'ఉదా: బంజారా హిల్స్, హైదరాబాద్'
    },
    property: {
      propType: 'ఆస్తి రకం',
      propTypes: {
        'Residential Flat / Apartment': 'ఫ్లాట్ / అపార్ట్‌మెంట్',
        'Independent House / Villa': 'స్వతంత్ర ఇల్లు / విల్లా',
        'Agricultural Land': 'వ్యవసాయ భూమి',
        'Plot / Open Land': 'ప్లాట్ / ఓపెన్ ల్యాండ్',
        'Commercial Property / Shop': 'వాణిజ్య ఆస్తి / షాప్'
      },
      unitNo: 'ఫ్లాట్ / ఇంటి / ప్లాట్ నం.',
      unitNoPh: 'ఉదా: ఫ్లాట్ 402, ప్లాట్ 18',
      locality: 'భవనం / లేఅవుట్ / ప్రాంతం',
      localityPh: 'ఉదా: గ్రీన్ వ్యూ అపార్ట్‌మెంట్స్',
      city: 'నగరం / జిల్లా',
      cityPh: 'ఉదా: హైదరాబాద్',
      surveyNo: 'సర్వే / ఖస్రా / ఖాతా నం.',
      surveyNoPh: 'ఉదా: సర్వే నం. 42/A',
      ownershipPercentage: 'చట్టపరమైన యాజమాన్య శాతం (%)',
      ownershipShare: 'పాత యాజమాన్య గమనిక (లెక్కింపుకు ఉపయోగించరు)',
      ownershipSharePh: 'ఉదా: 100% లేదా 50%',
      titleDocType: 'ప్రధాన యాజమాన్య పత్రం రకం',
      registrationNumber: 'రిజిస్ట్రేషన్ / డాక్యుమెంట్ నంబర్',
      subRegistrarOffice: 'సబ్-రిజిస్ట్రార్ కార్యాలయం',
      registrationDate: 'రిజిస్ట్రేషన్ తేదీ'
    },
    mutualFunds: {
      platform: 'బ్రోకర్ / ప్లాట్‌ఫామ్ పేరు',
      platformPh: 'ఉదా: Zerodha, Groww, CAMS',
      clientId: 'డీమ్యాట్ ఖాతా / క్లయింట్ ID / ఫోలియో నం.',
      clientIdPh: 'ఉదా: క్లయింట్ ID: AB1234 లేదా ఫోలియో నం.'
    },
    gold: {
      weight: 'సుమారు బరువు (గ్రాములు / తులాలలో)',
      weightPh: 'ఉదా: ~120 గ్రాముల 22K బంగారం',
      location: 'నిల్వ స్థలం / బ్యాంక్ లాకర్',
      locationPh: 'ఉదా: SBI లాకర్ #14, జూబ్లీహిల్స్ లేదా ఇంట్లో సేఫ్'
    },
    insurance: {
      provider: 'భీమా సంస్థ',
      providerPh: 'ఉదా: LIC, HDFC Life',
      policyType: 'పాలసీ రకం',
      policyTypes: {
        'Term Life Insurance': 'టర్మ్ లైఫ్ ఇన్సూరెన్స్',
        'Endowment / Money Back': 'ఎండోమెంట్ / మనీ బ్యాక్ / సేవింగ్స్ పాలసీ (ఉదా: జీవన్ లాభ్)',
        'ULIP / Market Linked': 'యూలిప్ (ULIP)',
        'Health Insurance': 'హెల్త్ ఇన్సూరెన్స్',
        'Other Policy': 'ఇతర భీమా పాలసీ'
      },
      policyNo: 'పాలసీ సంఖ్య',
      policyNoPh: 'ఉదా: పాలసీ నం: 98765432'
    },
    vehicle: {
      vehicleType: 'వాహనం రకం',
      vehicleTypes: {
        'Car / 4-Wheeler': 'కారు / 4-వీలర్',
        'Bike / 2-Wheeler': 'బైక్ / 2-వీలర్',
        'Commercial Vehicle': 'వాణిజ్య వాహనం'
      },
      makeModel: 'మేక్ & మోడల్',
      makeModelPh: 'ఉదా: Hyundai Creta, Honda City',
      regNo: 'రిజిస్ట్రేషన్ సంఖ్య',
      regNoPh: 'ఉదా: TS 09 EA 1234 / AP 09 AB 5678'
    },
    other: {
      title: 'ఆస్తి పేరు / వివరణ',
      titlePh: 'ఉదా: ప్రావిడెంట్ ఫండ్ (EPF), బిజినెస్ వాటా',
      details: 'గుర్తింపు వివరాలు / లొకేషన్',
      detailsPh: 'ఉదా: UAN: 100987654321, 25% వాటా'
    }
  },
  hi: {
    categoryLabel: 'संपत्ति श्रेणी',
    estimatedValue: 'अनुमानित मूल्य (₹)',
    approxHint: '(लगभग अनुमानित चलेगा)',
    willPreviewTag: '📜 वसीयत में कानूनी विवरण:',
    fillDetailsAbove: 'कृपया ऊपर विवरण दर्ज करें',
    removeAsset: 'हटाएं',
    categories: {
      'Bank Account / FD': '🏦 बैंक खाता / FD',
      'Property / Land': '🏠 मकान / जमीन / प्लॉट',
      'Mutual Funds / Stocks': '📈 म्यूचुअल फंड / शेयर',
      'Gold / Jewelry': '✨ सोना / आभूषण',
      'Insurance Policy': '🛡️ बीमा पॉलिसी',
      'Vehicle': '🚗 वाहन (कार / बाइक)',
      'Other Asset': '💼 अन्य संपत्ति'
    },
    bank: {
      bankName: 'बैंक का नाम',
      bankNamePh: 'उदा: SBI, HDFC Bank',
      accType: 'खाते का प्रकार',
      accTypes: {
        'Savings Account': 'बचत खाता (Savings Account)',
        'Fixed Deposit (FD)': 'सावधि जमा (FD)',
        'Current Account': 'चालू खाता (Current Account)',
        'Recurring Deposit (RD)': 'आवर्ती जमा (RD)'
      },
      last4: 'खाते के अंतिम 4 अंक',
      last4Ph: 'उदा: 4589',
      branch: 'शाखा / शहर',
      branchPh: 'उदा: बंजारा हिल्स, हैदराबाद'
    },
    property: {
      propType: 'संपत्ति का प्रकार',
      propTypes: {
        'Residential Flat / Apartment': 'आवासीय फ्लैट / अपार्टमेंट',
        'Independent House / Villa': 'स्वतंत्र मकान / विला',
        'Agricultural Land': 'कृषि भूमि',
        'Plot / Open Land': 'प्लॉट / खुली जमीन',
        'Commercial Property / Shop': 'व्यावसायिक संपत्ति / दुकान'
      },
      unitNo: 'फ्लैट / मकान / प्लॉट नं.',
      unitNoPh: 'उदा: फ्लैट 402, प्लॉट 18',
      locality: 'इमारत / कॉलोनी / इलाका',
      localityPh: 'उदा: ग्रीन व्यू अपार्टमेंट्स',
      city: 'शहर / जिला',
      cityPh: 'उदा: हैदराबाद',
      surveyNo: 'सर्वे / खसरा / खाता संख्या',
      surveyNoPh: 'उदा: सर्वे नं. 42/A',
      ownershipPercentage: 'कानूनी स्वामित्व प्रतिशत (%)',
      ownershipShare: 'पुरानी स्वामित्व टिप्पणी (गणना के लिए उपयोग नहीं)',
      ownershipSharePh: 'उदा: 100% या 50%',
      titleDocType: 'प्राथमिक स्वामित्व दस्तावेज प्रकार',
      registrationNumber: 'पंजीकरण / दस्तावेज संख्या',
      subRegistrarOffice: 'उप-पंजीयक कार्यालय',
      registrationDate: 'पंजीकरण तिथि'
    },
    mutualFunds: {
      platform: 'ब्रोकर / प्लेटफॉर्म का नाम',
      platformPh: 'उदा: Zerodha, Groww, CAMS, KFintech',
      clientId: 'डीमैट खाता / क्लाइंट आईडी / फोलियो नं.',
      clientIdPh: 'उदा: क्लाइंट आईडी: AB1234 या फोलियो नं.'
    },
    gold: {
      weight: 'अनुमानित वजन (ग्राम / तोले में)',
      weightPh: 'उदा: ~120 ग्राम 22K सोने के आभूषण',
      location: 'रखने का स्थान / बैंक लॉकर',
      locationPh: 'उदा: SBI लॉकर #14, जुबली हिल्स या घर की तिजोरी'
    },
    insurance: {
      provider: 'बीमा कंपनी',
      providerPh: 'उदा: LIC of India, HDFC Life',
      policyType: 'पॉलिसी का प्रकार',
      policyTypes: {
        'Term Life Insurance': 'टर्म लाइफ इंश्योरेंस',
        'Endowment / Money Back': 'एंडोमेंट / मनी बैक / सेविंग्स प्लान (उदा: जीवन लाभ)',
        'ULIP / Market Linked': 'यूलिप (ULIP)',
        'Health Insurance': 'स्वास्थ्य बीमा',
        'Other Policy': 'अन्य बीमा पॉलिसी'
      },
      policyNo: 'पॉलिसी संख्या',
      policyNoPh: 'उदा: पॉलिसी नं: 98765432'
    },
    vehicle: {
      vehicleType: 'वाहन का प्रकार',
      vehicleTypes: {
        'Car / 4-Wheeler': 'कार / 4-पहिया',
        'Bike / 2-Wheeler': 'बाइक / 2-पहिया',
        'Commercial Vehicle': 'व्यावसायिक वाहन'
      },
      makeModel: 'मेक और मॉडल',
      makeModelPh: 'उदा: Hyundai Creta, Honda City',
      regNo: 'पंजीकरण संख्या (Registration No.)',
      regNoPh: 'उदा: TS 09 EA 1234 / DL 01 AB 5678'
    },
    other: {
      title: 'संपत्ति का नाम / श्रेणी',
      titlePh: 'उदा: भविष्य निधि (EPF), व्यापार में शेयर, कलाकृति',
      details: 'पहचान विवरण / संख्या / स्थान',
      detailsPh: 'उदा: UAN: 100987654321, 25% शेयर'
    }
  }
};

const COLLATION_TEXT = {
  en: {
    title: 'Lifetime advancements to beneficiaries (Collation)',
    intro: 'Record qualifying expenses or advancements made for a child or beneficiary during your lifetime.',
    none: 'I have no such advancements to declare',
    choose: 'Select declaration status',
    beneficiary: 'Beneficiary / child',
    category: 'Expense category',
    amount: 'Amount (₹)',
    date: 'Date incurred',
    description: 'Description (optional)',
    evidence: 'Evidence reference (optional)',
    dispensation: 'Express dispensation was declared',
    dispensationEvidence: 'Dispensation evidence reference',
    add: 'Add advancement',
    remove: 'Remove',
    empty: 'No advancement records added.',
    categories: {
      HIGHER_STUDIES: 'Higher studies', SETTLEMENT_IN_LIFE: 'Settlement in life',
      PAYMENT_OF_DEBTS: 'Payment of debts', ORDINARY_MAINTENANCE_EDUCATION: 'Ordinary maintenance / education',
      EXPENSE_FOR_PARENT: 'Expense for parent', REMUNERATORY: 'Remuneratory',
      PARENTAL_EMBEZZLEMENT_COMPENSATION: 'Parental embezzlement compensation', OTHER: 'Other'
    }
  },
  te: {
    title: 'జీవితకాలంలో లబ్ధిదారులకు ఇచ్చిన అడ్వాన్స్‌లు',
    intro: 'పిల్లలు లేదా లబ్ధిదారుల కోసం చేసిన అర్హతగల ఖర్చులు / అడ్వాన్స్‌లను నమోదు చేయండి.',
    none: 'ఇలాంటి అడ్వాన్స్‌లు ఏవీ లేవు', choose: 'ప్రకటన స్థితిని ఎంచుకోండి',
    beneficiary: 'లబ్ధిదారు / పిల్లవాడు', category: 'ఖర్చు వర్గం', amount: 'మొత్తం (₹)', date: 'ఖర్చు తేదీ',
    description: 'వివరణ (ఐచ్ఛికం)', evidence: 'ఆధార సూచన (ఐచ్ఛికం)',
    dispensation: 'ప్రత్యేక మినహాయింపు ప్రకటించబడింది', dispensationEvidence: 'మినహాయింపు ఆధార సూచన',
    add: 'అడ్వాన్స్ జోడించండి', remove: 'తొలగించండి', empty: 'రికార్డులు ఏవీ జోడించలేదు.',
    categories: { HIGHER_STUDIES: 'ఉన్నత చదువులు', SETTLEMENT_IN_LIFE: 'జీవితంలో స్థిరపడేందుకు', PAYMENT_OF_DEBTS: 'అప్పుల చెల్లింపు', ORDINARY_MAINTENANCE_EDUCATION: 'సాధారణ నిర్వహణ / విద్య', EXPENSE_FOR_PARENT: 'తల్లిదండ్రుల ఖర్చు', REMUNERATORY: 'పారితోషికం', PARENTAL_EMBEZZLEMENT_COMPENSATION: 'తల్లిదండ్రుల అపహరణ పరిహారం', OTHER: 'ఇతర' }
  },
  hi: {
    title: 'जीवनकाल में लाभार्थियों को दिए गए अग्रिम',
    intro: 'बच्चे या लाभार्थी के लिए किए गए पात्र खर्च या अग्रिम दर्ज करें।',
    none: 'घोषित करने के लिए ऐसा कोई अग्रिम नहीं है', choose: 'घोषणा की स्थिति चुनें',
    beneficiary: 'लाभार्थी / बच्चा', category: 'खर्च की श्रेणी', amount: 'राशि (₹)', date: 'खर्च की तारीख',
    description: 'विवरण (वैकल्पिक)', evidence: 'साक्ष्य संदर्भ (वैकल्पिक)',
    dispensation: 'स्पष्ट छूट घोषित की गई', dispensationEvidence: 'छूट साक्ष्य संदर्भ',
    add: 'अग्रिम जोड़ें', remove: 'हटाएं', empty: 'कोई रिकॉर्ड नहीं जोड़ा गया।',
    categories: { HIGHER_STUDIES: 'उच्च शिक्षा', SETTLEMENT_IN_LIFE: 'जीवन में बसने हेतु', PAYMENT_OF_DEBTS: 'ऋण भुगतान', ORDINARY_MAINTENANCE_EDUCATION: 'सामान्य भरण-पोषण / शिक्षा', EXPENSE_FOR_PARENT: 'माता-पिता का खर्च', REMUNERATORY: 'पारिश्रमिक', PARENTAL_EMBEZZLEMENT_COMPENSATION: 'माता-पिता के गबन का मुआवजा', OTHER: 'अन्य' }
  }
};

const COLLATION_CATEGORIES = [
  'HIGHER_STUDIES', 'SETTLEMENT_IN_LIFE', 'PAYMENT_OF_DEBTS',
  'ORDINARY_MAINTENANCE_EDUCATION', 'EXPENSE_FOR_PARENT', 'REMUNERATORY',
  'PARENTAL_EMBEZZLEMENT_COMPENSATION', 'OTHER'
];

function renderCollationSection(state, lang) {
  const t = COLLATION_TEXT[lang] || COLLATION_TEXT.en;
  const collations = Array.isArray(state.collations) ? state.collations : [];
  const recipients = [
    ...(Array.isArray(state.beneficiaries) ? state.beneficiaries.map(item => ({ id: item.id, name: item.name, type: 'beneficiary' })) : []),
    ...(Array.isArray(state.familyStructure?.children) ? state.familyStructure.children.map(item => ({ id: item.id, name: item.name, type: 'child' })) : [])
  ].filter(item => item.id !== undefined && item.id !== null && item.name);
  const recipientOptions = recipients.map(item =>
    `<option value="${escapeHTML(String(item.id))}">${escapeHTML(item.name)}${item.type === 'child' ? ' (child)' : ''}</option>`
  ).join('');
  const rows = collations.map(item => `
    <div class="collation-record" data-collation-id="${escapeHTML(item.collationId)}">
      <span><strong>${escapeHTML(recipients.find(person => String(person.id) === String(item.beneficiaryId))?.name || item.beneficiaryId)}</strong>
      — ${escapeHTML(t.categories[item.expenseCategory] || item.expenseCategory || '')}
      — ₹${escapeHTML(String(item.amount))} — ${escapeHTML(item.incurredDate || '')}</span>
      <button type="button" class="btn-remove-row collation-remove" data-id="${escapeHTML(item.collationId)}">${escapeHTML(t.remove)}</button>
    </div>`).join('');

  return `
    <section class="collation-section mt-4" aria-labelledby="collationSectionTitle">
      <h3 id="collationSectionTitle">${escapeHTML(t.title)}</h3>
      <p class="text-sm text-muted">${escapeHTML(t.intro)}</p>
      <div class="form-group">
        <label class="form-label" for="collationDeclaration">${escapeHTML(t.choose)}</label>
        <select id="collationDeclaration" class="form-select collation-declaration">
          <option value="" ${state.hasNoCollationsDeclared == null ? 'selected' : ''}>${escapeHTML(t.choose)}</option>
          <option value="true" ${state.hasNoCollationsDeclared === true ? 'selected' : ''} ${collations.length ? 'disabled' : ''}>${escapeHTML(t.none)}</option>
          <option value="false" ${state.hasNoCollationsDeclared === false ? 'selected' : ''} ${collations.length ? '' : 'disabled'}>I have advancement records (add below)</option>
        </select>
      </div>
      <div class="collation-record-list">${rows || `<p class="text-sm text-muted">${escapeHTML(t.empty)}</p>`}</div>
      <div class="collation-entry-form">
        <div class="form-group">
          <label class="form-label">${escapeHTML(t.beneficiary)}</label>
          <select class="form-select collation-beneficiary" ${recipients.length ? '' : 'disabled'}>
            <option value="">${escapeHTML(t.beneficiary)}</option>${recipientOptions}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">${escapeHTML(t.category)}</label>
          <select class="form-select collation-category"><option value="">${escapeHTML(t.category)}</option>
            ${COLLATION_CATEGORIES.map(category => `<option value="${category}">${escapeHTML(t.categories[category])}</option>`).join('')}
          </select>
        </div>
        <div class="form-group"><label class="form-label">${escapeHTML(t.amount)}</label><input class="form-control collation-amount" type="number" min="0.01" step="0.01" inputmode="decimal"></div>
        <div class="form-group"><label class="form-label">${escapeHTML(t.date)}</label><input class="form-control collation-date" type="date"></div>
        <div class="form-group"><label class="form-label">${escapeHTML(t.description)}</label><input class="form-control collation-description" type="text" maxlength="500"></div>
        <div class="form-group"><label class="form-label">${escapeHTML(t.evidence)}</label><input class="form-control collation-evidence" type="text" maxlength="200"></div>
        <label class="form-check-label"><input class="collation-dispensation" type="checkbox"> ${escapeHTML(t.dispensation)}</label>
        <div class="form-group"><label class="form-label">${escapeHTML(t.dispensationEvidence)}</label><input class="form-control collation-dispensation-evidence" type="text" maxlength="200"></div>
        <button type="button" class="btn btn-primary collation-add" ${recipients.length ? '' : 'disabled'}>${escapeHTML(t.add)}</button>
        <p class="collation-error text-sm" role="alert" aria-live="polite"></p>
      </div>
    </section>`;
}

function bindCollationEvents(container) {
  const declaration = container.querySelector('.collation-declaration');
  declaration?.addEventListener('change', event => {
    const current = getState();
    const collations = Array.isArray(current.collations) ? current.collations : [];
    if (event.target.value === 'true' && collations.length === 0) updateState({ hasNoCollationsDeclared: true });
    else if (event.target.value === 'false' && collations.length > 0) updateState({ hasNoCollationsDeclared: false });
    else updateState({ hasNoCollationsDeclared: null });
  });

  container.querySelector('.collation-add')?.addEventListener('click', () => {
    const value = selector => container.querySelector(selector)?.value ?? '';
    const recipientId = value('.collation-beneficiary');
    const expenseCategory = value('.collation-category');
    const amount = Number(value('.collation-amount'));
    const incurredDate = value('.collation-date');
    const error = container.querySelector('.collation-error');
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(incurredDate) ? new Date(`${incurredDate}T00:00:00Z`) : null;
    const validDate = parsedDate && parsedDate.toISOString().slice(0, 10) === incurredDate;
    if (!recipientId || !expenseCategory || !Number.isFinite(amount) || amount <= 0 || !validDate) {
      if (error) error.textContent = 'Select a beneficiary, category, positive amount, and valid date.';
      return;
    }
    const current = getState();
    const cryptoObject = typeof crypto !== 'undefined' ? crypto : null;
    const collationId = cryptoObject?.randomUUID ? cryptoObject.randomUUID() : `collation_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const entry = {
      collationId,
      beneficiaryId: String(recipientId),
      entryType: 'EXPENSE_ADVANCEMENT',
      expenseCategory,
      amount,
      currency: 'INR',
      incurredDate,
      description: value('.collation-description'),
      evidenceReference: value('.collation-evidence'),
      dispensationDeclared: Boolean(container.querySelector('.collation-dispensation')?.checked),
      dispensationEvidenceReference: value('.collation-dispensation-evidence')
    };
    updateState({ collations: [...(current.collations || []), entry], hasNoCollationsDeclared: false });
    renderAssets();
  });

  container.querySelectorAll('.collation-remove').forEach(button => {
    button.addEventListener('click', event => {
      const id = event.currentTarget.dataset.id;
      const current = getState();
      const collations = (current.collations || []).filter(item => item.collationId !== id);
      updateState({ collations, hasNoCollationsDeclared: collations.length ? false : null });
      renderAssets();
    });
  });
}

function safeStr(val) {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val).trim();
  return '';
}

function normalizeAssetType(type) {
  const normalized = typeof type === 'string' ? type.trim() : type;
  if (normalized === 'Bank Account' || normalized === 'Bank') return 'Bank Account / FD';
  return normalized;
}

/**
 * Computes a formal, court-admissible legal description from structured fields
 */
export function computeAssetDesc(type, details = {}) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return '';
  switch (normalizeAssetType(type)) {
    case 'Bank Account / FD': {
      const bankName = safeStr(details.bankName);
      const accType = typeof details.accType === 'string' && details.accType.trim() ? details.accType.trim() : 'Savings Account';
      const last4 = safeStr(details.last4);
      const branch = safeStr(details.branch);
      if (!bankName && !last4) return safeStr(details.legacyDesc);
      const bPart = bankName ? `${bankName} ` : '';
      const aPart = accType ? `${accType} ` : 'Account ';
      const lPart = last4 ? `ending in ${last4}` : '';
      const brPart = branch ? `, ${branch}` : '';
      return `${bPart}${aPart}${lPart}${brPart}`.trim();
    }
    case 'Property / Land': {
      const propType = typeof details.propType === 'string' && details.propType.trim() ? details.propType.trim() : 'Residential Flat / Apartment';
      const parts = [safeStr(details.unitNo), safeStr(details.locality), safeStr(details.city)].filter(Boolean).join(', ');
      let base = parts ? `${propType} (${parts})` : (safeStr(details.legacyDesc) || propType);
      const cleanSurvey = safeStr(details.surveyNo);
      if (cleanSurvey) {
        base += ` [Survey/Khasra/CTS: ${cleanSurvey}]`;
      }
      const cleanShare = safeStr(details.ownershipShare);
      if (cleanShare) {
        base += ` [Share: ${cleanShare.endsWith('%') ? cleanShare : cleanShare + '%'}]`;
      }
      return base;
    }
    case 'Mutual Funds / Stocks': {
      const platform = safeStr(details.platform);
      const clientId = safeStr(details.clientId);
      if (!platform && !clientId) return safeStr(details.legacyDesc);
      const pPart = platform ? `${platform} ` : '';
      const idPart = clientId ? `(Account/Client: ${clientId})` : '';
      return `${pPart}Investment Holding ${idPart}`.trim();
    }
    case 'Gold / Jewelry': {
      const weight = safeStr(details.weight);
      const location = safeStr(details.location);
      if (!weight && !location) return safeStr(details.legacyDesc) || 'Gold & Jewelry';
      const wPart = weight ? `${weight} Gold & Jewelry` : 'Gold & Jewelry';
      const locPart = location ? ` kept at ${location}` : '';
      return `${wPart}${locPart}`.trim();
    }
    case 'Insurance Policy': {
      const provider = safeStr(details.provider);
      const policyType = typeof details.policyType === 'string' && details.policyType.trim() ? details.policyType.trim() : 'Term Life Insurance';
      const policyNo = safeStr(details.policyNo);
      if (!provider && !policyNo) return safeStr(details.legacyDesc);
      const pPart = provider ? `${provider} ` : '';
      const noPart = policyNo ? ` (Policy No: ${policyNo})` : '';
      return `${pPart}${policyType}${noPart}`.trim();
    }
    case 'Vehicle': {
      const vehicleType = typeof details.vehicleType === 'string' && details.vehicleType.trim() ? details.vehicleType.trim() : 'Car / 4-Wheeler';
      const makeModel = safeStr(details.makeModel);
      const regNo = safeStr(details.regNo);
      if (!makeModel && !regNo) return safeStr(details.legacyDesc);
      const mPart = makeModel || vehicleType;
      const regPart = regNo ? ` (Reg: ${regNo})` : '';
      return `${mPart}${regPart}`.trim();
    }
    case 'Other Asset':
    default: {
      const assetName = safeStr(details.assetName) || safeStr(details.title);
      const moreDetails = safeStr(details.details);
      if (assetName && moreDetails) return `${assetName} (${moreDetails})`;
      return (assetName || moreDetails || safeStr(details.legacyDesc)).trim();
    }
  }
}

/**
 * Initializes structured details if not already present, and clears any stale dummy mock values
 */
function ensureAssetDetails(asset) {
  // Normalize legacy category aliases before rendering so the correct fields,
  // selected category, and legal preview all use the canonical category.
  asset.type = normalizeAssetType(asset.type);
  if (!asset.details || typeof asset.details !== 'object' || Array.isArray(asset.details)) {
    asset.details = {};
  }
  // Sanitize any legacy mock dummy data left from prior sessions
  if (asset.desc === 'HDFC Savings Account (A/C: XXXX1234)' && (asset.value === '500000' || asset.value === 500000)) {
    asset.desc = '';
    asset.value = '';
    asset.details = {};
  }
  if (asset.desc === 'Flat No 402, Green View Apartments, Hyderabad' && (asset.value === '7500000' || asset.value === 7500000)) {
    asset.desc = '';
    asset.value = '';
    asset.details = {};
  }
  if (asset.details.bankName === 'HDFC Bank' && asset.details.last4 === '1234') {
    asset.details = {};
    asset.desc = '';
  }
  if (asset.details.unitNo === 'Flat No 402' && asset.details.locality === 'Green View Apartments') {
    asset.details = {};
    asset.desc = '';
  }
}

/**
 * Generates category-specific inputs HTML in the active language
 */
export function renderFieldsHTML(asset, lang = 'en') {
  const d = asset.details || {};
  const t = ASSET_I18N[lang] || ASSET_I18N.en;

  switch (normalizeAssetType(asset.type)) {
    case 'Bank Account / FD':
      return `
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.bank.bankName)}</label>
          <input type="text" class="form-control asset-subfield" data-field="bankName" data-id="${asset.id}"
            value="${escapeHTML(d.bankName || '')}" placeholder="${escapeHTML(t.bank.bankNamePh)}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.bank.accType)}</label>
          <select class="form-select asset-subfield" data-field="accType" data-id="${asset.id}">
            <option value="Savings Account" ${d.accType === 'Savings Account' ? 'selected' : ''}>${escapeHTML(t.bank.accTypes['Savings Account'])}</option>
            <option value="Fixed Deposit (FD)" ${d.accType === 'Fixed Deposit (FD)' ? 'selected' : ''}>${escapeHTML(t.bank.accTypes['Fixed Deposit (FD)'])}</option>
            <option value="Current Account" ${d.accType === 'Current Account' ? 'selected' : ''}>${escapeHTML(t.bank.accTypes['Current Account'])}</option>
            <option value="Recurring Deposit (RD)" ${d.accType === 'Recurring Deposit (RD)' ? 'selected' : ''}>${escapeHTML(t.bank.accTypes['Recurring Deposit (RD)'])}</option>
          </select>
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.bank.last4)}</label>
          <input type="text" class="form-control asset-subfield" data-field="last4" data-id="${asset.id}"
            value="${escapeHTML(d.last4 || '')}" placeholder="${escapeHTML(t.bank.last4Ph)}" maxlength="4" pattern="[0-9]{1,4}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.bank.branch)}</label>
          <input type="text" class="form-control asset-subfield" data-field="branch" data-id="${asset.id}"
            value="${escapeHTML(d.branch || '')}" placeholder="${escapeHTML(t.bank.branchPh)}">
        </div>
      `;

    case 'Property / Land':
      return `
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.propType)}</label>
          <select class="form-select asset-subfield" data-field="propType" data-id="${asset.id}">
            <option value="Residential Flat / Apartment" ${d.propType === 'Residential Flat / Apartment' ? 'selected' : ''}>${escapeHTML(t.property.propTypes['Residential Flat / Apartment'])}</option>
            <option value="Independent House / Villa" ${d.propType === 'Independent House / Villa' ? 'selected' : ''}>${escapeHTML(t.property.propTypes['Independent House / Villa'])}</option>
            <option value="Agricultural Land" ${d.propType === 'Agricultural Land' ? 'selected' : ''}>${escapeHTML(t.property.propTypes['Agricultural Land'])}</option>
            <option value="Plot / Open Land" ${d.propType === 'Plot / Open Land' ? 'selected' : ''}>${escapeHTML(t.property.propTypes['Plot / Open Land'])}</option>
            <option value="Commercial Property / Shop" ${d.propType === 'Commercial Property / Shop' ? 'selected' : ''}>${escapeHTML(t.property.propTypes['Commercial Property / Shop'])}</option>
          </select>
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.unitNo)}</label>
          <input type="text" class="form-control asset-subfield" data-field="unitNo" data-id="${asset.id}"
            value="${escapeHTML(d.unitNo || '')}" placeholder="${escapeHTML(t.property.unitNoPh)}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.locality)}</label>
          <input type="text" class="form-control asset-subfield" data-field="locality" data-id="${asset.id}"
            value="${escapeHTML(d.locality || '')}" placeholder="${escapeHTML(t.property.localityPh)}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.city)}</label>
          <input type="text" class="form-control asset-subfield" data-field="city" data-id="${asset.id}"
            value="${escapeHTML(d.city || '')}" placeholder="${escapeHTML(t.property.cityPh)}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.surveyNo || 'Survey / Khasra / CTS / Khata No.')}</label>
          <input type="text" class="form-control asset-subfield" data-field="surveyNo" data-id="${asset.id}"
            value="${escapeHTML(d.surveyNo || '')}" placeholder="${escapeHTML(t.property.surveyNoPh || 'e.g. Survey No. 42/A')}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.ownershipShare || 'Legacy ownership note (not used for calculation)')}</label>
          <input type="text" class="form-control asset-subfield" data-field="ownershipShare" data-id="${asset.id}"
            value="${escapeHTML(d.ownershipShare || '')}" placeholder="${escapeHTML(t.property.ownershipSharePh || 'e.g. 100% or 50%')}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.titleDocType || 'Primary Title Document Type')}</label>
          <select class="form-select asset-subfield" data-field="titleDocType" data-id="${asset.id}">
            <option value="">Select title document type</option>
            <option value="REGISTERED_SALE_DEED" ${d.titleDocType === 'REGISTERED_SALE_DEED' ? 'selected' : ''}>Registered Sale Deed</option>
            <option value="REGISTERED_PARTITION_DEED" ${d.titleDocType === 'REGISTERED_PARTITION_DEED' ? 'selected' : ''}>Registered Partition Deed</option>
            <option value="FINAL_INVENTORY_DECREE" ${d.titleDocType === 'FINAL_INVENTORY_DECREE' ? 'selected' : ''}>Final Inventory Decree</option>
            <option value="GOVERNMENT_GRANT" ${d.titleDocType === 'GOVERNMENT_GRANT' ? 'selected' : ''}>Government Grant</option>
            <option value="REGISTERED_GIFT_DEED" ${d.titleDocType === 'REGISTERED_GIFT_DEED' ? 'selected' : ''}>Registered Gift Deed</option>
          </select>
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.registrationNumber || 'Registration / Document Number')}</label>
          <input type="text" class="form-control asset-subfield" data-field="registrationNumber" data-id="${asset.id}"
            value="${escapeHTML(d.registrationNumber || '')}" autocomplete="off">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.subRegistrarOffice || 'Sub-Registrar Office')}</label>
          <input type="text" class="form-control asset-subfield" data-field="subRegistrarOffice" data-id="${asset.id}"
            value="${escapeHTML(d.subRegistrarOffice || '')}" autocomplete="off">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.property.registrationDate || 'Registration Date')}</label>
          <input type="date" class="form-control asset-subfield" data-field="registrationDate" data-id="${asset.id}"
            value="${escapeHTML(d.registrationDate || '')}">
        </div>
      `;

    case 'Mutual Funds / Stocks':
      return `
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.mutualFunds.platform)}</label>
          <input type="text" class="form-control asset-subfield" data-field="platform" data-id="${asset.id}"
            value="${escapeHTML(d.platform || '')}" placeholder="${escapeHTML(t.mutualFunds.platformPh)}">
        </div>
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.mutualFunds.clientId)}</label>
          <input type="text" class="form-control asset-subfield" data-field="clientId" data-id="${asset.id}"
            value="${escapeHTML(d.clientId || '')}" placeholder="${escapeHTML(t.mutualFunds.clientIdPh)}">
        </div>
      `;

    case 'Gold / Jewelry':
      return `
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.gold.weight)}</label>
          <input type="text" class="form-control asset-subfield" data-field="weight" data-id="${asset.id}"
            value="${escapeHTML(d.weight || '')}" placeholder="${escapeHTML(t.gold.weightPh)}">
        </div>
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.gold.location)}</label>
          <input type="text" class="form-control asset-subfield" data-field="location" data-id="${asset.id}"
            value="${escapeHTML(d.location || '')}" placeholder="${escapeHTML(t.gold.locationPh)}">
        </div>
      `;

    case 'Insurance Policy':
      return `
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.insurance.provider)}</label>
          <input type="text" class="form-control asset-subfield" data-field="provider" data-id="${asset.id}"
            value="${escapeHTML(d.provider || '')}" placeholder="${escapeHTML(t.insurance.providerPh)}">
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.insurance.policyType)}</label>
          <select class="form-select asset-subfield" data-field="policyType" data-id="${asset.id}">
            <option value="Term Life Insurance" ${d.policyType === 'Term Life Insurance' ? 'selected' : ''}>${escapeHTML(t.insurance.policyTypes['Term Life Insurance'])}</option>
            <option value="Endowment / Money Back" ${d.policyType === 'Endowment / Money Back' ? 'selected' : ''}>${escapeHTML(t.insurance.policyTypes['Endowment / Money Back'])}</option>
            <option value="ULIP / Market Linked" ${d.policyType === 'ULIP / Market Linked' ? 'selected' : ''}>${escapeHTML(t.insurance.policyTypes['ULIP / Market Linked'])}</option>
            <option value="Health Insurance" ${d.policyType === 'Health Insurance' ? 'selected' : ''}>${escapeHTML(t.insurance.policyTypes['Health Insurance'])}</option>
            <option value="Other Policy" ${d.policyType === 'Other Policy' ? 'selected' : ''}>${escapeHTML(t.insurance.policyTypes['Other Policy'])}</option>
          </select>
        </div>
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.insurance.policyNo)}</label>
          <input type="text" class="form-control asset-subfield" data-field="policyNo" data-id="${asset.id}"
            value="${escapeHTML(d.policyNo || '')}" placeholder="${escapeHTML(t.insurance.policyNoPh)}">
        </div>
      `;

    case 'Vehicle':
      return `
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.vehicle.vehicleType)}</label>
          <select class="form-select asset-subfield" data-field="vehicleType" data-id="${asset.id}">
            <option value="Car / 4-Wheeler" ${d.vehicleType === 'Car / 4-Wheeler' ? 'selected' : ''}>${escapeHTML(t.vehicle.vehicleTypes['Car / 4-Wheeler'])}</option>
            <option value="Bike / 2-Wheeler" ${d.vehicleType === 'Bike / 2-Wheeler' ? 'selected' : ''}>${escapeHTML(t.vehicle.vehicleTypes['Bike / 2-Wheeler'])}</option>
            <option value="Commercial Vehicle" ${d.vehicleType === 'Commercial Vehicle' ? 'selected' : ''}>${escapeHTML(t.vehicle.vehicleTypes['Commercial Vehicle'])}</option>
          </select>
        </div>
        <div class="asset-field-item">
          <label class="asset-field-label">${escapeHTML(t.vehicle.makeModel)}</label>
          <input type="text" class="form-control asset-subfield" data-field="makeModel" data-id="${asset.id}"
            value="${escapeHTML(d.makeModel || '')}" placeholder="${escapeHTML(t.vehicle.makeModelPh)}">
        </div>
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.vehicle.regNo)}</label>
          <input type="text" class="form-control asset-subfield" data-field="regNo" data-id="${asset.id}"
            value="${escapeHTML(d.regNo || '')}" placeholder="${escapeHTML(t.vehicle.regNoPh)}">
        </div>
      `;

    case 'Other Asset':
    default:
      return `
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.other.title)}</label>
          <input type="text" class="form-control asset-subfield" data-field="assetName" data-id="${asset.id}"
            value="${escapeHTML(d.assetName || d.legacyDesc || '')}" placeholder="${escapeHTML(t.other.titlePh)}">
        </div>
        <div class="asset-field-item" style="grid-column: span 2;">
          <label class="asset-field-label">${escapeHTML(t.other.details)}</label>
          <input type="text" class="form-control asset-subfield" data-field="details" data-id="${asset.id}"
            value="${escapeHTML(d.details || '')}" placeholder="${escapeHTML(t.other.detailsPh)}">
        </div>
      `;
  }
}

export function renderAssets() {
  const container = document.getElementById('assetsContainer');
  if (!container) return;

  const state = getState();
  const lang = getCurrentLang();
  const t = ASSET_I18N[lang] || ASSET_I18N.en;
  container.innerHTML = '';

  state.assets.forEach((asset, index) => {
    ensureAssetDetails(asset);
    const descText = asset.desc || computeAssetDesc(asset.type, asset.details) || t.fillDetailsAbove;

    const row = document.createElement('div');
    row.className = 'dynamic-row asset-card-structured';
    row.innerHTML = `
      <!-- Card Header: Title/Badge on Left, Remove Button on Right -->
      <div class="asset-card-header">
        <div class="asset-card-title">
          <span class="asset-num-badge">#${index + 1}</span>
          <span class="asset-title-text" id="badgeName_${asset.id}">${escapeHTML(t.categories[asset.type] || asset.type)}</span>
        </div>
        ${state.assets.length > 1 ? `
          <button type="button" class="btn-remove-row" data-id="${asset.id}" title="${escapeHTML(t.removeAsset)}" aria-label="${escapeHTML(t.removeAsset)}">
            <span class="remove-cross">&times;</span>
            <span class="remove-text">${escapeHTML(t.removeAsset)}</span>
          </button>
        ` : ''}
      </div>

      <!-- Top Row: Category & Estimated Value in a Clean 50/50 Grid -->
      <div class="asset-card-top-grid">
        <div class="form-group mb-0">
          <label class="form-label">${escapeHTML(t.categoryLabel)}</label>
          <select class="form-select asset-type" data-id="${asset.id}">
            <option value="Bank Account / FD" ${asset.type === 'Bank Account / FD' ? 'selected' : ''}>${escapeHTML(t.categories['Bank Account / FD'])}</option>
            <option value="Property / Land" ${asset.type === 'Property / Land' ? 'selected' : ''}>${escapeHTML(t.categories['Property / Land'])}</option>
            <option value="Mutual Funds / Stocks" ${asset.type === 'Mutual Funds / Stocks' ? 'selected' : ''}>${escapeHTML(t.categories['Mutual Funds / Stocks'])}</option>
            <option value="Gold / Jewelry" ${asset.type === 'Gold / Jewelry' ? 'selected' : ''}>${escapeHTML(t.categories['Gold / Jewelry'])}</option>
            <option value="Insurance Policy" ${asset.type === 'Insurance Policy' ? 'selected' : ''}>${escapeHTML(t.categories['Insurance Policy'])}</option>
            <option value="Vehicle" ${asset.type === 'Vehicle' ? 'selected' : ''}>${escapeHTML(t.categories['Vehicle'])}</option>
            <option value="Other Asset" ${asset.type === 'Other Asset' ? 'selected' : ''}>${escapeHTML(t.categories['Other Asset'])}</option>
          </select>
        </div>

        <div class="form-group mb-0">
          <label class="form-label">
            <span>${escapeHTML(t.estimatedValue)}</span>
            <span class="text-xs text-muted font-normal">(${escapeHTML(t.approxHint)})</span>
          </label>
          <input type="number" class="form-control asset-val" data-id="${asset.id}"
            value="${escapeHTML(asset.value || '')}"
            placeholder="e.g. 500000">
          <div class="asset-rupee-words text-xs font-semibold mt-1" id="rupeeWords_${asset.id}"
            style="color:var(--accent-gold);min-height:16px;">
            ${asset.value ? escapeHTML(formatIndianRupeeWords(asset.value)) : ''}
          </div>
        </div>
      </div>

      <!-- User-declared legal ownership; never treated as verified title evidence. -->
      <div class="asset-ownership-row">
        <label class="asset-field-label" for="assetOwnership_${asset.id}">${escapeHTML(t.property.ownershipPercentage || 'Legal Ownership Percentage (%)')}</label>
        <input id="assetOwnership_${asset.id}" type="number" min="0" max="100" step="0.01"
          inputmode="decimal" class="form-control asset-ownership-field" data-id="${asset.id}"
          value="${asset.ownershipPercentage ?? ''}" placeholder="0–100">
        <small class="text-xs text-muted">User declaration only; not proof of title or independent verification.</small>
      </div>

      <!-- Specific Dynamic Input Fields for this Asset Category -->
      <div class="asset-fields-grid" id="assetFields_${asset.id}">
        ${renderFieldsHTML(asset, lang)}
      </div>

      <!-- Live Legal Will Preview Summary -->
      <div class="asset-preview-bar" id="assetPreviewBar_${asset.id}">
        <span class="preview-tag">${escapeHTML(t.willPreviewTag)}</span>
        <span class="preview-text" id="previewText_${asset.id}">${escapeHTML(descText)}</span>
      </div>
    `;
    container.appendChild(row);
  });

  container.insertAdjacentHTML('beforeend', renderCollationSection(state, lang));
  bindAssetRowEvents();
  bindCollationEvents(container);
}

function bindAssetRowEvents() {
  const lang = getCurrentLang();
  const t = ASSET_I18N[lang] || ASSET_I18N.en;

  // Category change listener: re-renders fields for this card
  document.querySelectorAll('.asset-type').forEach(el => {
    el.addEventListener('change', (e) => {
      const id = Number(e.target.dataset.id);
      const newType = e.target.value;
      const curState = getState();
      const assets = curState.assets.map(a => {
        if (a.id === id) {
          const freshDetails = {};
          return { ...a, type: newType, details: freshDetails, desc: computeAssetDesc(newType, freshDetails) };
        }
        return a;
      });
      updateState({ assets });

      // Dynamically update card header badge
      const curLang = getCurrentLang();
      const curT = ASSET_I18N[curLang] || ASSET_I18N.en;
      const badgeEl = document.getElementById(`badgeName_${id}`);
      if (badgeEl) {
        badgeEl.textContent = curT.categories[newType] || newType;
      }

      // Dynamically re-render fields area
      const targetAsset = assets.find(a => a.id === id);
      const fieldsGrid = document.getElementById(`assetFields_${id}`);
      if (fieldsGrid && targetAsset) {
        fieldsGrid.innerHTML = renderFieldsHTML(targetAsset, curLang);
        bindSubfieldEvents(fieldsGrid, id);
      }
      const previewText = document.getElementById(`previewText_${id}`);
      if (previewText && targetAsset) {
        previewText.textContent = targetAsset.desc || curT.fillDetailsAbove;
      }
    });
  });

  // Value input listener
  document.querySelectorAll('.asset-val').forEach(el => {
    el.addEventListener('input', (e) => {
      const id = Number(e.target.dataset.id);
      const curState = getState();
      const assets = curState.assets.map(a => a.id === id ? { ...a, value: e.target.value } : a);
      updateState({ assets });

      const wordsEl = document.getElementById(`rupeeWords_${id}`);
      if (wordsEl) {
        wordsEl.textContent = e.target.value ? formatIndianRupeeWords(e.target.value) : '';
      }
    });
  });

  // Explicit numeric ownership declaration listener.
  document.querySelectorAll('.asset-ownership-field').forEach(el => {
    el.addEventListener('input', (e) => {
      const id = Number(e.target.dataset.id);
      const raw = e.target.value;
      const assets = getState().assets.map(a => {
        if (a.id !== id) return a;
        if (raw === '') {
          const next = { ...a };
          delete next.ownershipPercentage;
          return next;
        }
        return { ...a, ownershipPercentage: Number(raw) };
      });
      updateState({ assets });
    });
  });

  // Delete row listener
  document.querySelectorAll('.btn-remove-row').forEach(el => {
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-remove-row') || e.currentTarget;
      const id = Number(btn?.dataset?.id);
      if (!isNaN(id)) {
        removeAsset(id);
      }
    });
  });

  // Bind subfield inputs
  document.querySelectorAll('.asset-fields-grid').forEach(grid => {
    const id = Number(grid.id.replace('assetFields_', ''));
    bindSubfieldEvents(grid, id);
  });
}

function bindSubfieldEvents(container, id) {
  container.querySelectorAll('.asset-subfield').forEach(input => {
    const handler = (e) => {
      const field = e.target.dataset.field;
      const value = e.target.value;
      const curState = getState();
      const assets = curState.assets.map(a => {
        if (a.id === id) {
          const details = { ...(a.details || {}), [field]: value };
          const desc = computeAssetDesc(a.type, details);
          return { ...a, details, desc };
        }
        return a;
      });
      updateState({ assets });

      const targetAsset = assets.find(a => a.id === id);
      const curLang = getCurrentLang();
      const curT = ASSET_I18N[curLang] || ASSET_I18N.en;
      const previewText = document.getElementById(`previewText_${id}`);
      if (previewText && targetAsset) {
        previewText.textContent = targetAsset.desc || curT.fillDetailsAbove;
      }
    };

    input.addEventListener('input', handler);
    input.addEventListener('change', handler);
  });
}

export function addNewAsset(type = 'Bank Account / FD') {
  const state = getState();
  const newId = (state.assets.length ? Math.max(...state.assets.map(a => a.id)) : 0) + 1;
  const newAsset = { id: newId, type, details: {}, desc: '', value: '' };
  const assets = [...state.assets, newAsset];
  updateState({ assets });
  renderAssets();

  // Auto-focus first input of newly added card
  setTimeout(() => {
    const newField = document.querySelector(`#assetFields_${newId} input`);
    if (newField) newField.focus();
  }, 50);

  return newAsset;
}

export function removeAsset(id) {
  const state = getState();
  const assets = state.assets.filter(a => a.id !== id);
  updateState({ assets });
  renderAssets();
}

// Automatically re-render if language changes while on page
if (typeof window !== 'undefined') {
  window.addEventListener('languageChanged', () => {
    if (document.getElementById('assetsContainer')) {
      renderAssets();
    }
  });
}
