const DOMPurify = window.DOMPurify;
const STORAGE_KEYS={token:'zynclick_token',user:'zynclick_user',language:'zynclick_language',campaignDraft:'zynclick_campaign_draft_v2'};
const DEFAULT_PRODUCTION_API_BASE='';
const DEFAULT_PRODUCTION_API_FALLBACKS=[];
const BRAND_MARK_ASSET='/zynclick-mark.png?v=20260314r17';

function sanitizeBaseUrl(value,fallback){
 const raw=String(value||'').trim();
 if(!raw)return fallback;
 return raw.replace(/\/+$/,'');
}
function normalizeCandidate(value){
 const raw=String(value||'').trim();
 if(!raw)return '';
 return raw.replace(/\/+$/,'');
}
function parseApiFallbackCandidates(value){
 if(!value)return [];
 if(Array.isArray(value))return value.map(normalizeCandidate).filter(Boolean);
 return String(value).split(',').map(normalizeCandidate).filter(Boolean);
}

function readRuntimeApiBase(){
 if(typeof window==='undefined')return DEFAULT_PRODUCTION_API_BASE;
 const runtimeConfig=window.ZYNCLICK_CONFIG&&typeof window.ZYNCLICK_CONFIG==='object'?window.ZYNCLICK_CONFIG:{};
 const configured=
  runtimeConfig.API_BASE_URL||
  runtimeConfig.API_BASE||
  runtimeConfig.PUBLIC_API_URL||
  runtimeConfig.PUBLIC_BASE_URL||
  window.__ZYNCLICK_API_BASE__||
  window.PUBLIC_API_URL||
  '';
 return sanitizeBaseUrl(configured,DEFAULT_PRODUCTION_API_BASE);
}
function readRuntimeApiFallbacks(){
 if(typeof window==='undefined')return [];
 const runtimeConfig=window.ZYNCLICK_CONFIG&&typeof window.ZYNCLICK_CONFIG==='object'?window.ZYNCLICK_CONFIG:{};
 return parseApiFallbackCandidates(
  runtimeConfig.API_FALLBACK_URLS||
  runtimeConfig.API_BASE_FALLBACKS||
  runtimeConfig.PUBLIC_API_FALLBACK_URLS||
  window.__ZYNCLICK_API_FALLBACKS__||
  window.PUBLIC_API_FALLBACK_URLS||
  []
 );
}
function uniqueCandidates(list){
 const seen=new Set();
 const output=[];
 for(const item of list){
  const value=normalizeCandidate(item);
  if(!value||seen.has(value))continue;
  seen.add(value);
  output.push(value);
 }
 return output;
}
function buildApiBaseCandidates(){
 const runtimeBase=readRuntimeApiBase();
 const runtimeFallbacks=readRuntimeApiFallbacks();
 if(typeof window==='undefined')return uniqueCandidates([runtimeBase,...runtimeFallbacks,...DEFAULT_PRODUCTION_API_FALLBACKS,DEFAULT_PRODUCTION_API_BASE]);
 const host=String(window.location.hostname||'').toLowerCase();
 const sameOrigin=normalizeCandidate(window.location.origin);
 const isLocal=['localhost','127.0.0.1'].includes(host);
 const isLocalLikeBase=(value)=>{
  const candidate=normalizeCandidate(value);
  if(!candidate)return false;
  try{
   const parsed=new URL(candidate);
   return ['localhost','127.0.0.1'].includes(String(parsed.hostname||'').toLowerCase());
  }catch{
   return false;
  }
 };
 const safeRuntimeFallbacks=isLocal?runtimeFallbacks:runtimeFallbacks.filter((candidate)=>!isLocalLikeBase(candidate));
 if(isLocal){
  const localRuntime=[runtimeBase,...runtimeFallbacks].filter(isLocalLikeBase);
  return uniqueCandidates([sameOrigin,...localRuntime,'http://localhost:3001','http://127.0.0.1:3001']);
 }
 return uniqueCandidates([runtimeBase,sameOrigin,...safeRuntimeFallbacks,...DEFAULT_PRODUCTION_API_FALLBACKS.filter((candidate)=>!isLocalLikeBase(candidate)),DEFAULT_PRODUCTION_API_BASE]);
}
function joinApiUrl(base,path){
 const normalizedPath=String(path||'');
 const prefix=normalizeCandidate(base);
 if(!prefix)return normalizedPath;
 return `${prefix}${normalizedPath}`;
}

const API_BASE_CANDIDATES=buildApiBaseCandidates();
const USE_SAME_ORIGIN_API=Boolean(window.ZYNCLICK_CONFIG?.SAME_ORIGIN_API);
let ACTIVE_API_BASE=API_BASE_CANDIDATES[0]||'';
const state={token:'',user:null,uiLanguage:'en',profile:null,websites:[],adUnits:[],campaigns:[],payments:{current_balance:0,spendable_balance:0,withdrawable_balance:0,ad_credit_balance:0,payout_threshold:100,platform_fee_rate:0.3,publisher_share_rate:0.7,withdrawal_maintenance_rate:0,pending_order_expiry_minutes:20,last_transaction:null,transactions:[],methods:[],integrity:null,default_method:null},accountDeletionRequest:null,report:null};
let SESSION_REFRESH_IN_FLIGHT=null;
let SESSION_HEARTBEAT_TIMER=null;
let WEBSITE_RULE_CACHE_SOURCE=null;
let WEBSITE_RULE_CACHE=null;
let ADMIN_USER_PROFILE_CACHE=null;
const PREVIEW_VIDEO_FRAME_CACHE=new Map();
const PREVIEW_VIDEO_FRAME_TASKS=new Map();
const DOM_TRANSLATION_SOURCE_TEXT=new WeakMap();
const DOM_TRANSLATION_ATTRIBUTE_SOURCE=new WeakMap();
const DOM_TRANSLATION_CACHE=new Map();
let DOM_TRANSLATION_OBSERVER=null;
let DOM_TRANSLATION_TIMER=null;
let DOM_TRANSLATION_REQUEST_ID=0;
let DOM_TRANSLATION_MUTATION_LOCK=false;
const TOKEN_REFRESH_THRESHOLD_MS=15*60*1000;
const TOKEN_REFRESH_CHECK_INTERVAL_MS=60*1000;
const CAMPAIGN_PAGE_LIMIT=100;
const CAMPAIGN_MAX_PAGES=20;
const WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT=1000000;
const WEBSITE_UNLIMITED_DAILY_ADS_LIMIT=2000000000;
let page=String(document.body.dataset.page||'').toLowerCase();
const NAV_COLLAPSE_BREAKPOINT=980;
const AUTH_PAGES=new Set(['login','signup']);
const ADMIN_ONLY_PAGES=new Set([
 'admin-dashboard',
 'admin-users',
 'admin-publishers',
 'admin-campaigns',
 'admin-websites',
 'admin-ad-units',
 'admin-account-deletions',
 'admin-support-tickets',
]);
const PUBLISHER_ONLY_PAGES=new Set(['publisher-dashboard','websites','inventory','ad-units','reports','payments']);
const SHARED_PROTECTED_PAGES=new Set(['settings','workflow-center','workflow-detail','error-center','help-feedback']);
const PROTECTED_PAGES=new Set([...ADMIN_ONLY_PAGES,...PUBLISHER_ONLY_PAGES,...SHARED_PROTECTED_PAGES]);
const SESSION_NAV_PAGES=new Set([...PROTECTED_PAGES]);

function resolveAppRootPath(){
 if(typeof window==='undefined')return '/';
 try{
  const scriptTag=Array.from(document.querySelectorAll('script[src]')).find((node)=>/script\.js(?:\?|$)/i.test(String(node.getAttribute('src')||'')));
  const source=scriptTag&&scriptTag.getAttribute('src')?scriptTag.getAttribute('src'):'script.js';
  const scriptUrl=new URL(String(source||'script.js'),window.location.href);
  const path=String(scriptUrl.pathname||'/');
  const slashIndex=path.lastIndexOf('/');
  const base=slashIndex>=0?path.slice(0,slashIndex+1):'/';
  return base||'/';
 }catch{
  return '/';
 }
}
const APP_ROOT_PATH=resolveAppRootPath();
function toAppPath(path){
 const value=String(path||'').trim();
 if(!value)return APP_ROOT_PATH;
 if(value.startsWith('#')||/^(https?:)?\/\//i.test(value)||value.startsWith('mailto:'))return value;
 const normalized=value.replace(/^\/+/,'');
 return `${APP_ROOT_PATH}${normalized}`;
}
function navigateReplace(path){
 window.location.replace(toAppPath(path));
}
function pathBasename(path){
 const cleaned=String(path||'').split('#')[0].split('?')[0].replace(/\\/g,'/');
 if(!cleaned)return '';
 const parts=cleaned.split('/').filter(Boolean);
 return parts.length?parts[parts.length-1].toLowerCase():'';
}
const AD_CATEGORIES={
 WEB:['GENERAL','TECH','FINANCE','GAMING','NEWS','EDUCATION','ENTERTAINMENT','LIFESTYLE','HEALTH','TRAVEL','SPORTS','AUTOMOTIVE','ECOMMERCE','FOOD','REAL_ESTATE','JOBS','SOCIAL','OTT','MUSIC','UTILITY','PRODUCTIVITY','FITNESS','SHOPPING','SAAS'],
 APP:['GENERAL','TECH','FINANCE','GAMING','NEWS','EDUCATION','ENTERTAINMENT','LIFESTYLE','HEALTH','TRAVEL','SPORTS','AUTOMOTIVE','ECOMMERCE','FOOD','REAL_ESTATE','JOBS','SOCIAL','OTT','MUSIC','UTILITY','PRODUCTIVITY','FITNESS','SHOPPING','SAAS'],
};
const AD_PLATFORM_VALUES=['WEB','APP'];
const TERMS_VERSION='2026.02-global';
const SUPPORT_EMAIL='support@zynclick.network';
const SUPPORT_ALT_EMAIL='zynclickofficial@gmail.com';
const SUPPORT_DOMAIN='zynclick.network';
const SUPPORT_MAILTO=`mailto:${SUPPORT_EMAIL}`;
const SUPPORT_ALT_MAILTO=`mailto:${SUPPORT_ALT_EMAIL}`;
const POPULAR_UI_LANGUAGES=[
 {code:'en',label:'English'},
 {code:'hi',label:'Hindi - हिन्दी'},
 {code:'bn',label:'Bengali - বাংলা'},
 {code:'te',label:'Telugu - తెలుగు'},
 {code:'mr',label:'Marathi - मराठी'},
 {code:'ta',label:'Tamil - தமிழ்'},
 {code:'ur',label:'Urdu - اردو'},
 {code:'gu',label:'Gujarati - ગુજરાતી'},
 {code:'kn',label:'Kannada - ಕನ್ನಡ'},
 {code:'ml',label:'Malayalam - മലയാളം'},
 {code:'pa',label:'Punjabi - ਪੰਜਾਬੀ'},
 {code:'es',label:'Spanish - Español'},
 {code:'fr',label:'French - Français'},
 {code:'de',label:'German - Deutsch'},
 {code:'pt',label:'Portuguese - Português'},
 {code:'ru',label:'Russian - Русский'},
 {code:'ar',label:'Arabic - العربية'},
 {code:'zh',label:'Chinese - 中文'},
 {code:'ja',label:'Japanese - 日本語'},
 {code:'id',label:'Indonesian - Bahasa Indonesia'},
];
const POPULAR_UI_LANGUAGE_CODES=new Set(POPULAR_UI_LANGUAGES.map((item)=>item.code));
[
 {code:'it',label:'Italian'},
 {code:'ko',label:'Korean'},
 {code:'tr',label:'Turkish'},
 {code:'nl',label:'Dutch'},
 {code:'pl',label:'Polish'},
 {code:'vi',label:'Vietnamese'},
 {code:'th',label:'Thai'},
 {code:'fa',label:'Persian'},
 {code:'he',label:'Hebrew'},
 {code:'uk',label:'Ukrainian'},
 {code:'ms',label:'Malay'},
 {code:'fil',label:'Filipino'},
 {code:'sv',label:'Swedish'},
 {code:'no',label:'Norwegian'},
 {code:'da',label:'Danish'},
 {code:'fi',label:'Finnish'},
 {code:'cs',label:'Czech'},
 {code:'ro',label:'Romanian'},
 {code:'hu',label:'Hungarian'},
 {code:'el',label:'Greek'},
].forEach((language)=>{
 if(POPULAR_UI_LANGUAGE_CODES.has(language.code))return;
 POPULAR_UI_LANGUAGES.push(language);
 POPULAR_UI_LANGUAGE_CODES.add(language.code);
});
const RTL_UI_LANGUAGES=new Set(['ar','ur','fa','he']);
const FULL_SITE_I18N_ENDPOINT='/api/public/i18n/translate';
const FULL_SITE_I18N_BATCH_SIZE=36;
const FULL_SITE_I18N_MAX_TEXT_LENGTH=700;
const FULL_SITE_I18N_MAX_BATCH_CHARACTERS=18000;
const UI_TRANSLATIONS={
en:{language:'Language',language_hint:'Applies to workspace navigation, profile panels, and primary actions.',profile_settings:'Profile & Settings',security_activity:'Security Activity',help_center:'Help Center',feedback:'Feedback',policy_center:'Policy Center',logout:'Logout',notifications:'Notifications',close:'Close',user_verification_profile:'User Verification Profile',overview:'Overview',websites_posted:'Websites Posted',live_pending_campaigns:'Live/Pending Campaigns',wallet_balance:'Wallet Balance',ad_credit:'Ad Credit',active_campaigns:'Active Campaigns',approved_sites:'Approved Sites',support_tickets:'Support Tickets'},
 hi:{language:'भाषा',language_hint:'यह वर्कस्पेस नेविगेशन, प्रोफाइल पैनल और मुख्य एक्शन पर लागू होता है।',profile_settings:'प्रोफाइल और सेटिंग्स',security_activity:'सुरक्षा गतिविधि',help_center:'सहायता केंद्र',feedback:'फीडबैक',policy_center:'पॉलिसी सेंटर',logout:'लॉगआउट',notifications:'सूचनाएं',close:'बंद करें',user_verification_profile:'यूज़र वेरिफिकेशन प्रोफाइल',overview:'ओवरव्यू',websites_posted:'पोस्ट की गई वेबसाइटें',live_pending_campaigns:'लाइव/पेंडिंग कैंपेन',wallet_balance:'वॉलेट बैलेंस',ad_credit:'ऐड क्रेडिट',active_campaigns:'सक्रिय कैंपेन',approved_sites:'स्वीकृत वेबसाइटें'},
 bn:{language:'ভাষা',language_hint:'এটি ওয়ার্কস্পেস নেভিগেশন, প্রোফাইল প্যানেল এবং প্রধান অ্যাকশনে প্রযোজ্য।',profile_settings:'প্রোফাইল ও সেটিংস',security_activity:'নিরাপত্তা কার্যকলাপ',help_center:'সহায়তা কেন্দ্র',feedback:'ফিডব্যাক',policy_center:'পলিসি সেন্টার',logout:'লগআউট',notifications:'নোটিফিকেশন',close:'বন্ধ করুন',user_verification_profile:'ইউজার ভেরিফিকেশন প্রোফাইল',overview:'ওভারভিউ',websites_posted:'পোস্ট করা ওয়েবসাইট',live_pending_campaigns:'লাইভ/পেন্ডিং ক্যাম্পেইন',wallet_balance:'ওয়ালেট ব্যালেন্স',ad_credit:'অ্যাড ক্রেডিট',active_campaigns:'সক্রিয় ক্যাম্পেইন',approved_sites:'অনুমোদিত ওয়েবসাইট'},
 te:{language:'భాష',language_hint:'ఇది వర్క్‌స్పేస్ నావిగేషన్, ప్రొఫైల్ ప్యానెల్స్ మరియు ప్రధాన చర్యలకు వర్తిస్తుంది.',profile_settings:'ప్రొఫైల్ & సెట్టింగ్స్',security_activity:'భద్రతా కార్యకలాపం',help_center:'సహాయ కేంద్రం',feedback:'ఫీడ్‌బ్యాక్',policy_center:'పాలసీ సెంటర్',logout:'లాగౌట్',notifications:'నోటిఫికేషన్స్',close:'మూసివేయండి',user_verification_profile:'యూజర్ వెరిఫికేషన్ ప్రొఫైల్',overview:'ఓవerview',websites_posted:'పోస్ట్ చేసిన వెబ్‌సైట్లు',live_pending_campaigns:'లైవ్/పెండింగ్ క్యాంపెయిన్స్',wallet_balance:'వాలెట్ బ్యాలెన్స్',ad_credit:'యాడ్ క్రెడిట్',active_campaigns:'యాక్టివ్ క్యాంపెయిన్స్',approved_sites:'అప్రూవ్డ్ వెబ్‌సైట్లు'},
 mr:{language:'भाषा',language_hint:'हे वर्कस्पेस नेव्हिगेशन, प्रोफाइल पॅनेल आणि मुख्य क्रियांवर लागू होते.',profile_settings:'प्रोफाइल आणि सेटिंग्ज',security_activity:'सुरक्षा क्रियाकलाप',help_center:'मदत केंद्र',feedback:'अभिप्राय',policy_center:'पॉलिसी सेंटर',logout:'लॉगआउट',notifications:'सूचना',close:'बंद करा',user_verification_profile:'वापरकर्ता पडताळणी प्रोफाइल',overview:'आढावा',websites_posted:'पोस्ट केलेल्या वेबसाईट्स',live_pending_campaigns:'लाइव्ह/प्रलंबित मोहिमा',wallet_balance:'वॉलेट शिल्लक',ad_credit:'जाहिरात क्रेडिट',active_campaigns:'सक्रिय मोहिमा',approved_sites:'मंजूर वेबसाईट्स'},
 ta:{language:'மொழி',language_hint:'இது பணிப்பகுதி வழிசெலுத்தல், சுயவிவர பலகைகள் மற்றும் முக்கிய செயல்களுக்கு பொருந்தும்.',profile_settings:'சுயவிவரம் & அமைப்புகள்',security_activity:'பாதுகாப்பு செயல்பாடு',help_center:'உதவி மையம்',feedback:'கருத்து',policy_center:'கொள்கை மையம்',logout:'வெளியேறு',notifications:'அறிவிப்புகள்',close:'மூடு',user_verification_profile:'பயனர் சரிபார்ப்பு சுயவிவரம்',overview:'மேலோட்டம்',websites_posted:'பதிவுசெய்யப்பட்ட இணையதளங்கள்',live_pending_campaigns:'நேரலை/நிலுவை பிரச்சாரங்கள்',wallet_balance:'வாலெட் இருப்பு',ad_credit:'விளம்பர கிரெடிட்',active_campaigns:'செயலில் உள்ள பிரச்சாரங்கள்',approved_sites:'அங்கீகரிக்கப்பட்ட இணையதளங்கள்'},
 ur:{language:'زبان',language_hint:'یہ ورک اسپیس نیویگیشن، پروفائل پینلز اور اہم ایکشنز پر لاگو ہوتا ہے۔',profile_settings:'پروفائل اور سیٹنگز',security_activity:'سیکیورٹی سرگرمی',help_center:'مدد مرکز',feedback:'فیڈبیک',policy_center:'پالیسی سینٹر',logout:'لاگ آؤٹ',notifications:'اطلاعات',close:'بند کریں',user_verification_profile:'یوزر ویریفکیشن پروفائل',overview:'جائزہ',websites_posted:'شائع شدہ ویب سائٹس',live_pending_campaigns:'لائیو/زیر التوا مہمات',wallet_balance:'والیٹ بیلنس',ad_credit:'ایڈ کریڈٹ',active_campaigns:'فعال مہمات',approved_sites:'منظور شدہ ویب سائٹس'},
 gu:{language:'ભાષા',language_hint:'આ વર્કસ્પેસ નેવિગેશન, પ્રોફાઇલ પેનલ અને મુખ્ય ક્રિયાઓ પર લાગુ પડે છે.',profile_settings:'પ્રોફાઇલ અને સેટિંગ્સ',security_activity:'સુરક્ષા પ્રવૃત્તિ',help_center:'મદદ કેન્દ્ર',feedback:'પ્રતિસાદ',policy_center:'પોલિસી સેન્ટર',logout:'લોગઆઉટ',notifications:'સૂચનાઓ',close:'બંધ કરો',user_verification_profile:'વપરાશકર્તા વેરિફિકેશન પ્રોફાઇલ',overview:'ઝાંખી',websites_posted:'પોસ્ટ કરેલી વેબસાઇટ્સ',live_pending_campaigns:'લાઇવ/બાકી કેમ્પેઇન',wallet_balance:'વોલેટ બેલેન્સ',ad_credit:'એડ ક્રેડિટ',active_campaigns:'સક્રિય કેમ્પેઇન',approved_sites:'મંજૂર વેબસાઇટ્સ'},
 kn:{language:'ಭಾಷೆ',language_hint:'ಇದು ವರ್ಕ್‌ಸ್ಪೇಸ್ ನ್ಯಾವಿಗೇಶನ್, ಪ್ರೊಫೈಲ್ ಪ್ಯಾನೆಲ್ ಮತ್ತು ಪ್ರಮುಖ ಕ್ರಿಯೆಗಳಿಗೆ ಅನ್ವಯಿಸುತ್ತದೆ.',profile_settings:'ಪ್ರೊಫೈಲ್ ಮತ್ತು ಸೆಟ್ಟಿಂಗ್ಸ್',security_activity:'ಭದ್ರತಾ ಚಟುವಟಿಕೆ',help_center:'ಸಹಾಯ ಕೇಂದ್ರ',feedback:'ಪ್ರತಿಕ್ರಿಯೆ',policy_center:'ಪಾಲಿಸಿ ಸೆಂಟರ್',logout:'ಲಾಗ್‌ಔಟ್',notifications:'ಅಧಿಸೂಚನೆಗಳು',close:'ಮುಚ್ಚಿ',user_verification_profile:'ಬಳಕೆದಾರ ಪರಿಶೀಲನಾ ಪ್ರೊಫೈಲ್',overview:'ಒವರ್‌ವ್ಯೂ',websites_posted:'ಪೋಸ್ಟ್ ಮಾಡಿದ ವೆಬ್‌ಸೈಟ್‌ಗಳು',live_pending_campaigns:'ಲೈವ್/ಬಾಕಿ ಕ್ಯಾಂಪೇನ್‌ಗಳು',wallet_balance:'ವಾಲೆಟ್ ಬ್ಯಾಲೆನ್ಸ್',ad_credit:'ಜಾಹೀರಾತು ಕ್ರೆಡಿಟ್',active_campaigns:'ಸಕ್ರಿಯ ಕ್ಯಾಂಪೇನ್‌ಗಳು',approved_sites:'ಅಂಗೀಕೃತ ವೆಬ್‌ಸೈಟ್‌ಗಳು'},
 ml:{language:'ഭാഷ',language_hint:'ഇത് വർക്ക്‌സ്പേസ് നാവിഗേഷൻ, പ്രൊഫൈൽ പാനലുകൾ, പ്രധാന പ്രവർത്തനങ്ങൾ എന്നിവയ്ക്ക് ബാധകമാണ്.',profile_settings:'പ്രൊഫൈൽ & ക്രമീകരണങ്ങൾ',security_activity:'സുരക്ഷാ പ്രവർത്തനം',help_center:'സഹായ കേന്ദ്രം',feedback:'ഫീഡ്ബാക്ക്',policy_center:'പോളിസി സെൻറർ',logout:'ലോഗ്ഔട്ട്',notifications:'അറിയിപ്പുകൾ',close:'അടയ്ക്കുക',user_verification_profile:'ഉപയോക്തൃ പരിശോധന പ്രൊഫൈൽ',overview:'അവലോകനം',websites_posted:'പോസ്റ്റ് ചെയ്ത വെബ്സൈറ്റുകൾ',live_pending_campaigns:'ലൈവ്/പെൻഡിംഗ് ക്യാമ്പെയ്‌നുകൾ',wallet_balance:'വാലറ്റ് ബാലൻസ്',ad_credit:'അഡ് ക്രെഡിറ്റ്',active_campaigns:'ആക്റ്റീവ് ക്യാമ്പെയ്‌നുകൾ',approved_sites:'അംഗീകൃത വെബ്സൈറ്റുകൾ'},
 pa:{language:'ਭਾਸ਼ਾ',language_hint:'ਇਹ ਵਰਕਸਪੇਸ ਨੇਵੀਗੇਸ਼ਨ, ਪ੍ਰੋਫਾਈਲ ਪੈਨਲ ਅਤੇ ਮੁੱਖ ਐਕਸ਼ਨਾਂ ਤੇ ਲਾਗੂ ਹੁੰਦਾ ਹੈ।',profile_settings:'ਪ੍ਰੋਫਾਈਲ ਅਤੇ ਸੈਟਿੰਗਜ਼',security_activity:'ਸੁਰੱਖਿਆ ਗਤੀਵਿਧੀ',help_center:'ਮਦਦ ਕੇਂਦਰ',feedback:'ਫੀਡਬੈਕ',policy_center:'ਪਾਲਿਸੀ ਸੈਂਟਰ',logout:'ਲੌਗਆਉਟ',notifications:'ਸੂਚਨਾਵਾਂ',close:'ਬੰਦ ਕਰੋ',user_verification_profile:'ਯੂਜ਼ਰ ਵੇਰੀਫਿਕੇਸ਼ਨ ਪ੍ਰੋਫਾਈਲ',overview:'ਸੰਖੇਪ ਜਾਣਕਾਰੀ',websites_posted:'ਪੋਸਟ ਕੀਤੀਆਂ ਵੈਬਸਾਈਟਾਂ',live_pending_campaigns:'ਲਾਈਵ/ਬਕਾਇਆ ਕੈਂਪੇਨ',wallet_balance:'ਵਾਲਿਟ ਬੈਲੰਸ',ad_credit:'ਐਡ ਕਰੇਡਿਟ',active_campaigns:'ਸਰਗਰਮ ਕੈਂਪੇਨ',approved_sites:'ਮੰਜ਼ੂਰਸ਼ੁਦਾ ਵੈਬਸਾਈਟਾਂ'},
 es:{language:'Idioma',language_hint:'Se aplica a la navegacion del espacio de trabajo, los paneles de perfil y las acciones principales.',profile_settings:'Perfil y configuracion',security_activity:'Actividad de seguridad',help_center:'Centro de ayuda',feedback:'Comentarios',policy_center:'Centro de politicas',logout:'Cerrar sesion',notifications:'Notificaciones',close:'Cerrar',user_verification_profile:'Perfil de verificacion del usuario',overview:'Resumen',websites_posted:'Sitios web publicados',live_pending_campaigns:'Campanas activas/pendientes',wallet_balance:'Saldo de billetera',ad_credit:'Credito publicitario',active_campaigns:'Campanas activas',approved_sites:'Sitios aprobados'},
 fr:{language:'Langue',language_hint:'S applique a la navigation de l espace de travail, aux panneaux de profil et aux actions principales.',profile_settings:'Profil et parametres',security_activity:'Activite de securite',help_center:'Centre d aide',feedback:'Commentaires',policy_center:'Centre des politiques',logout:'Se deconnecter',notifications:'Notifications',close:'Fermer',user_verification_profile:'Profil de verification utilisateur',overview:'Vue d ensemble',websites_posted:'Sites publies',live_pending_campaigns:'Campagnes actives/en attente',wallet_balance:'Solde du portefeuille',ad_credit:'Credit pub',active_campaigns:'Campagnes actives',approved_sites:'Sites approuves'},
 de:{language:'Sprache',language_hint:'Gilt fur die Workspace-Navigation, Profilbereiche und primare Aktionen.',profile_settings:'Profil und Einstellungen',security_activity:'Sicherheitsaktivitat',help_center:'Hilfezentrum',feedback:'Feedback',policy_center:'Richtliniencenter',logout:'Abmelden',notifications:'Benachrichtigungen',close:'Schliessen',user_verification_profile:'Benutzerprufungsprofil',overview:'Uberblick',websites_posted:'Veroffentlichte Websites',live_pending_campaigns:'Live-/Ausstehende Kampagnen',wallet_balance:'Wallet-Guthaben',ad_credit:'Anzeigen-Guthaben',active_campaigns:'Aktive Kampagnen',approved_sites:'Genehmigte Websites'},
 pt:{language:'Idioma',language_hint:'Aplica-se a navegacao do workspace, paineis de perfil e acoes principais.',profile_settings:'Perfil e configuracoes',security_activity:'Atividade de seguranca',help_center:'Central de ajuda',feedback:'Feedback',policy_center:'Central de politicas',logout:'Sair',notifications:'Notificacoes',close:'Fechar',user_verification_profile:'Perfil de verificacao do usuario',overview:'Visao geral',websites_posted:'Sites publicados',live_pending_campaigns:'Campanhas ativas/pendentes',wallet_balance:'Saldo da carteira',ad_credit:'Credito de anuncios',active_campaigns:'Campanhas ativas',approved_sites:'Sites aprovados'},
 ru:{language:'Язык',language_hint:'Применяется к навигации рабочего пространства, панелям профиля и основным действиям.',profile_settings:'Профиль и настройки',security_activity:'Активность безопасности',help_center:'Центр помощи',feedback:'Обратная связь',policy_center:'Центр политик',logout:'Выйти',notifications:'Уведомления',close:'Закрыть',user_verification_profile:'Профиль проверки пользователя',overview:'Обзор',websites_posted:'Размещенные сайты',live_pending_campaigns:'Активные/ожидающие кампании',wallet_balance:'Баланс кошелька',ad_credit:'Рекламный кредит',active_campaigns:'Активные кампании',approved_sites:'Одобренные сайты'},
 ar:{language:'اللغة',language_hint:'ينطبق هذا على تنقل مساحة العمل ولوحات الملف الشخصي والاجراءات الرئيسية.',profile_settings:'الملف الشخصي والاعدادات',security_activity:'نشاط الامان',help_center:'مركز المساعدة',feedback:'ملاحظات',policy_center:'مركز السياسات',logout:'تسجيل الخروج',notifications:'الاشعارات',close:'اغلاق',user_verification_profile:'ملف التحقق من المستخدم',overview:'نظرة عامة',websites_posted:'المواقع المنشورة',live_pending_campaigns:'الحملات النشطة/المعلقة',wallet_balance:'رصيد المحفظة',ad_credit:'رصيد اعلاني',active_campaigns:'الحملات النشطة',approved_sites:'المواقع المعتمدة'},
 zh:{language:'语言',language_hint:'适用于工作区导航、个人资料面板和主要操作。',profile_settings:'个人资料和设置',security_activity:'安全活动',help_center:'帮助中心',feedback:'反馈',policy_center:'政策中心',logout:'退出登录',notifications:'通知',close:'关闭',user_verification_profile:'用户验证资料',overview:'概览',websites_posted:'已发布网站',live_pending_campaigns:'进行中/待处理活动',wallet_balance:'钱包余额',ad_credit:'广告额度',active_campaigns:'活动中的广告活动',approved_sites:'已批准网站'},
 ja:{language:'言語',language_hint:'ワークスペースのナビゲーション、プロフィールパネル、主要アクションに適用されます。',profile_settings:'プロフィールと設定',security_activity:'セキュリティ活動',help_center:'ヘルプセンター',feedback:'フィードバック',policy_center:'ポリシーセンター',logout:'ログアウト',notifications:'通知',close:'閉じる',user_verification_profile:'ユーザー確認プロフィール',overview:'概要',websites_posted:'掲載済みサイト',live_pending_campaigns:'ライブ/保留中のキャンペーン',wallet_balance:'ウォレット残高',ad_credit:'広告クレジット',active_campaigns:'アクティブなキャンペーン',approved_sites:'承認済みサイト'},
 id:{language:'Bahasa',language_hint:'Berlaku untuk navigasi workspace, panel profil, dan aksi utama.',profile_settings:'Profil & Pengaturan',security_activity:'Aktivitas keamanan',help_center:'Pusat bantuan',feedback:'Masukan',policy_center:'Pusat kebijakan',logout:'Keluar',notifications:'Notifikasi',close:'Tutup',user_verification_profile:'Profil verifikasi pengguna',overview:'Ringkasan',websites_posted:'Situs yang diposting',live_pending_campaigns:'Kampanye aktif/tertunda',wallet_balance:'Saldo dompet',ad_credit:'Kredit iklan',active_campaigns:'Kampanye aktif',approved_sites:'Situs disetujui'},
};
const FALLBACK_GEO_COUNTRY_CODES=[
 'AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ',
 'BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ',
 'CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW','CX','CY','CZ',
 'DE','DJ','DK','DM','DO','DZ',
 'EC','EE','EG','EH','ER','ES','ET',
 'FI','FJ','FK','FM','FO','FR',
 'GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY',
 'HK','HM','HN','HR','HT','HU',
 'ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT',
 'JE','JM','JO','JP',
 'KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ',
 'LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY',
 'MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ',
 'NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ',
 'OM',
 'PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY',
 'QA',
 'RE','RO','RS','RU','RW',
 'SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SY','SZ',
 'TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ',
 'UA','UG','UM','US','UY','UZ',
 'VA','VC','VE','VG','VI','VN','VU',
 'WF','WS',
 'YE','YT',
 'ZA','ZM','ZW'
];

function geoCountryOptions(){
 const toOption=(code,name)=>({code:String(code||'').toUpperCase(),name:String(name||code||'').trim()});
 if(typeof Intl!=='undefined'&&typeof Intl.DisplayNames==='function'&&typeof Intl.supportedValuesOf==='function'){
  try{
   const dn=new Intl.DisplayNames(['en'],{type:'region'});
   const list=Intl.supportedValuesOf('region').filter((code)=>/^[A-Z]{2}$/.test(code)).map((code)=>toOption(code,dn.of(code)||code)).filter((item)=>item.code&&item.name&&item.name.toUpperCase()!==item.code).sort((a,b)=>a.name.localeCompare(b.name));
   if(list.length>0)return list;
  }catch{}
 }
 const dnFallback=typeof Intl!=='undefined'&&typeof Intl.DisplayNames==='function'?new Intl.DisplayNames(['en'],{type:'region'}):null;
 return Array.from(new Set(FALLBACK_GEO_COUNTRY_CODES)).map((code)=>toOption(code,dnFallback?.of(code)||code)).sort((a,b)=>a.name.localeCompare(b.name));
}

function parseJSON(v,f){try{return JSON.parse(v);}catch{return f;}}
function esc(v){return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function formatDate(v){if(!v)return '-';const d=new Date(v);return Number.isNaN(d.getTime())?'-':d.toLocaleString();}
function inr(v){const n=Number(v||0);return Number.isFinite(n)?`INR ${n.toFixed(2)}`:'INR 0.00';}
function firebaseConfig(){
 const cfg=window.ZYNCLICK_CONFIG&&typeof window.ZYNCLICK_CONFIG==='object'?window.ZYNCLICK_CONFIG:{};
 const projectId=String(
  cfg.PUBLIC_FIREBASE_PROJECT_ID||
  cfg.FIREBASE_PROJECT_ID||
  window.PUBLIC_FIREBASE_PROJECT_ID||
  window.FIREBASE_PROJECT_ID||
  ''
 ).trim();
 const authDomain=String(
  cfg.PUBLIC_FIREBASE_AUTH_DOMAIN||
  window.PUBLIC_FIREBASE_AUTH_DOMAIN||
  (projectId?`${projectId}.firebaseapp.com`:'')
 ).trim();
 return {
  apiKey:String(
   cfg.PUBLIC_FIREBASE_API_KEY||
   cfg.FIREBASE_WEB_API_KEY||
   window.PUBLIC_FIREBASE_API_KEY||
   window.FIREBASE_WEB_API_KEY||
   ''
  ).trim(),
  authDomain,
  projectId,
 };
}
function hasFirebaseLoginConfig(){
 const cfg=firebaseConfig();
 return Boolean(cfg.apiKey&&cfg.authDomain&&cfg.projectId);
}
function friendlyFirebaseError(payload){
 const code=String(payload&&payload.error&&payload.error.message?payload.error.message:'').toUpperCase();
 if(!code)return 'Firebase auth request failed.';
 if(code.includes('INVALID_LOGIN_CREDENTIALS'))return 'Invalid Firebase email or password.';
 if(code.includes('INVALID_PASSWORD'))return 'Invalid Firebase email or password.';
 if(code.includes('INVALID_EMAIL'))return 'Invalid Firebase email format.';
 if(code.includes('MISSING_EMAIL'))return 'Email is required.';
 if(code.includes('USER_DISABLED'))return 'Firebase user is disabled.';
 if(code.includes('EMAIL_NOT_FOUND'))return 'No Firebase account found for this email.';
 if(code.includes('TOO_MANY_ATTEMPTS_TRY_LATER'))return 'Too many attempts. Try again later.';
 if(code.includes('EMAIL_EXISTS'))return 'This email already exists in Firebase.';
 if(code.includes('WEAK_PASSWORD'))return 'Firebase password is too weak.';
 return `Firebase auth failed (${code.replace(/_/g,' ')})`;
}
async function firebaseSignInWithPassword(email,password){
 const cfg=firebaseConfig();
 if(!cfg.apiKey)throw new Error('Firebase API key is missing.');
 const endpoint=`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(cfg.apiKey)}`;
 const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:String(email||'').trim(),password:String(password||''),returnSecureToken:true})});
 const payload=await res.json().catch(()=>null);
 if(!res.ok||!payload||!payload.idToken)throw new Error(friendlyFirebaseError(payload));
 return payload;
}
async function firebaseSignUpWithPassword(email,password){
 const cfg=firebaseConfig();
 if(!cfg.apiKey)throw new Error('Firebase API key is missing.');
 const endpoint=`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(cfg.apiKey)}`;
 const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:String(email||'').trim(),password:String(password||''),returnSecureToken:true})});
 const payload=await res.json().catch(()=>null);
 if(!res.ok||!payload||!payload.idToken)throw new Error(friendlyFirebaseError(payload));
 return payload;
}
async function firebaseSendPasswordResetEmail(email){
 const cfg=firebaseConfig();
 if(!cfg.apiKey)throw new Error('Firebase API key is missing.');
 const normalizedEmail=String(email||'').trim();
 if(!normalizedEmail)throw new Error('Enter email first.');
 const endpoint=`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(cfg.apiKey)}`;
 const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestType:'PASSWORD_RESET',email:normalizedEmail})});
 const payload=await res.json().catch(()=>null);
 if(!res.ok)throw new Error(friendlyFirebaseError(payload));
 return true;
}
async function firebaseSendVerificationEmail(idToken){
 const cfg=firebaseConfig();
 if(!cfg.apiKey||!idToken)throw new Error('Firebase verification is not available.');
 const endpoint=`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(cfg.apiKey)}`;
 const res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestType:'VERIFY_EMAIL',idToken})});
 const payload=await res.json().catch(()=>null);
 if(!res.ok)throw new Error(friendlyFirebaseError(payload));
 return true;
}
async function ensureFirebaseIdentityForSignup(email,password){
 if(!hasFirebaseLoginConfig())throw new Error('Firebase login is disabled. Configure PUBLIC_FIREBASE_* first.');
 try{
  return await firebaseSignUpWithPassword(email,password);
 }catch(err){
  const message=String(err&&err.message?err.message:err).toLowerCase();
  if(!message.includes('already exists'))throw err;
 }
 try{
  return await firebaseSignInWithPassword(email,password);
 }catch{
  throw new Error('Firebase account exists with different password. Use "Send Firebase Reset Link" on login page first.');
 }
}

async function firebaseBridgeLoginWithPassword(email,password,role='PUBLISHER',apiKey=''){
 const firebaseSession=await firebaseSignInWithPassword(email,password);
 return extractData(await request('/api/auth/firebase-login',{method:'POST',auth:false,body:{id_token:firebaseSession.idToken,role,api_key:String(apiKey||'').trim()||undefined,allow_account_creation:false}}));
}
async function discoverPreferredLoginMethod(email){
 const normalizedEmail=String(email||'').trim();
 if(!normalizedEmail)return null;
 const payload=extractData(await request('/api/auth/discover',{method:'POST',auth:false,body:{email:normalizedEmail}}));
 const preferred=String(payload&&payload.preferred_method||'').trim().toLowerCase();
 if(preferred==='firebase'||preferred==='password'||preferred==='signup')return preferred;
 return null;
}

let toastTimerSeed=0;
function getToastHost(){
 let host=document.getElementById('toastHost');
 if(host)return host;
 host=document.createElement('div');
 host.id='toastHost';
 host.className='toast-host';
 document.body.appendChild(host);
 return host;
}
function toast(message,type='info'){
 const text=String(message||'').trim();
 if(!text)return;
 const host=getToastHost();
 const item=document.createElement('div');
 const toastId=`toast-${Date.now()}-${toastTimerSeed++}`;
 item.className=`toast toast-${type}`;
 item.setAttribute('role','status');
 item.setAttribute('aria-live','polite');
 item.dataset.toastId=toastId;

 const content=document.createElement('span');
 content.className='toast-text';
 content.textContent=text;
 item.appendChild(content);

 const close=document.createElement('button');
 close.type='button';
 close.className='toast-close';
 close.setAttribute('aria-label','Dismiss notification');
 close.textContent='x';
 close.addEventListener('click',()=>item.remove());
 item.appendChild(close);

 host.appendChild(item);
 requestAnimationFrame(()=>item.classList.add('show'));
 window.setTimeout(()=>{
  if(!item.isConnected)return;
  item.classList.remove('show');
  window.setTimeout(()=>item.remove(),220);
 },4200);
}

function saveSession(t,u){state.token=t||'';state.user=u||null;if(state.user)localStorage.setItem(STORAGE_KEYS.user,JSON.stringify(state.user));else localStorage.removeItem(STORAGE_KEYS.user);}
function clearSession(){
 saveSession('',null);
 stopNotificationCenter();
 if(SESSION_HEARTBEAT_TIMER){
  window.clearInterval(SESSION_HEARTBEAT_TIMER);
  SESSION_HEARTBEAT_TIMER=null;
 }
}
function hydrate(){
 state.user=parseJSON(localStorage.getItem(STORAGE_KEYS.user),null);
}
function decodeJwtPayload(token){
 const raw=String(token||'').trim();
 if(!raw)return null;
 const parts=raw.split('.');
 if(parts.length<2)return null;
 try{
  const normalized=parts[1].replace(/-/g,'+').replace(/_/g,'/');
  const padded=normalized.padEnd(Math.ceil(normalized.length/4)*4,'=');
  const decoded=atob(padded);
  return parseJSON(decoded,null);
 }catch{
  return null;
 }
}
function getTokenExpiryMs(token){
 const payload=decodeJwtPayload(token);
 const exp=Number(payload&&payload.exp);
 if(!Number.isFinite(exp)||exp<=0)return null;
 return exp*1000;
}
function msUntilTokenExpiry(){
 const expiry=getTokenExpiryMs(state.token);
 if(!expiry)return null;
 return expiry-Date.now();
}
async function refreshSessionIfNeeded(force=false){
 if(SESSION_REFRESH_IN_FLIGHT)return SESSION_REFRESH_IN_FLIGHT;
 SESSION_REFRESH_IN_FLIGHT=(async()=>{
  try{
   const data=extractData(await request('/api/auth/refresh',{method:'POST',auth:false}));
   if(data && data.user){
    const mergedUser={...(state.user||{}),...(data.user||{})};
    saveSession('',mergedUser);
    return true;
   }
   return false;
  }catch(e){
   return false;
  }finally{
   SESSION_REFRESH_IN_FLIGHT=null;
  }
 })();
 return SESSION_REFRESH_IN_FLIGHT;
}
function startSessionHeartbeat(){
 if(SESSION_HEARTBEAT_TIMER)return;
 SESSION_HEARTBEAT_TIMER=window.setInterval(()=>{
  refreshSessionIfNeeded(false).catch(()=>{});
 },TOKEN_REFRESH_CHECK_INTERVAL_MS);
}
function stopSessionHeartbeat(){
 if(!SESSION_HEARTBEAT_TIMER)return;
 window.clearInterval(SESSION_HEARTBEAT_TIMER);
 SESSION_HEARTBEAT_TIMER=null;
}
function formToObject(form){return Object.fromEntries(new FormData(form).entries());}
function getFormFromEvent(event){
 const current=event&&event.currentTarget;
 if(current instanceof HTMLFormElement)return current;
 const target=event&&event.target;
 if(target instanceof HTMLFormElement)return target;
 const submitter=event&&'submitter' in event?event.submitter:null;
 if(submitter instanceof HTMLElement){
  const owner=submitter.closest('form');
  if(owner instanceof HTMLFormElement)return owner;
 }
 return null;
}
function safeFormReset(form){if(form&&typeof form.reset==='function')form.reset();}
function extractData(p){return p&&typeof p==='object'&&'data' in p?p.data:p;}
function errMsg(e){
 if(e&&typeof e==='object'&&'payload' in e){
  const p=e.payload;
  if(p&&typeof p==='object'){
   if(Array.isArray(p.errors)&&p.errors.length){
    const firstIssue=p.errors.find((issue)=>issue&&typeof issue==='object'&&'message' in issue);
    if(firstIssue&&typeof firstIssue==='object'&&'message' in firstIssue)return String(firstIssue.message||'').trim()||String(p.message||'Validation error');
   }
   if('message' in p)return String(p.message);
  }
  if(typeof p==='string'&&/<(?:!doctype\s+html|html\b|head\b|body\b)/i.test(p))return 'Service temporarily unavailable. Please try again.';
  return String(p).slice(0,300);
 }
 return e instanceof Error?e.message:String(e);
}
function extractRetryAfterSeconds(error){
 if(!error||typeof error!=='object')return 0;
 const payload='payload' in error?error.payload:null;
 const retryFromPayload=payload&&typeof payload==='object'&&'retry_after_seconds' in payload?Number(payload.retry_after_seconds):0;
 if(Number.isFinite(retryFromPayload)&&retryFromPayload>0)return Math.ceil(retryFromPayload);
 const retryFromError='retry_after_seconds' in error?Number(error.retry_after_seconds):0;
 if(Number.isFinite(retryFromError)&&retryFromError>0)return Math.ceil(retryFromError);
 return 0;
}
function formatSecondsToClock(total){
 const seconds=Math.max(0,Math.floor(Number(total)||0));
 const mins=Math.floor(seconds/60);
 const rem=seconds%60;
 if(mins<=0)return `${rem}s`;
 const mm=String(mins).padStart(2,'0');
 const ss=String(rem).padStart(2,'0');
 return `${mm}:${ss}`;
}
function isMissingPublisherProfileError(e){return errMsg(e).toLowerCase().includes('publisher profile not found');}
function publisherCampaignCountElement(){return document.getElementById('campaignCount')||document.getElementById('adUnitCount');}
function setPublisherCampaignCount(value){const count=Math.max(0,Number(value||0));const el=publisherCampaignCountElement();if(el)el.textContent=String(Number.isFinite(count)?count:0);}
function renderCampaignOverviewCards(){const list=Array.isArray(state.campaigns)?state.campaigns:[];const statuses=list.reduce((acc,item)=>{const status=String(item?.status||'DRAFT').toUpperCase();acc[status]=(acc[status]||0)+1;return acc;},{});setPublisherCampaignCount(list.length);const total=document.getElementById('campaignTotalCount');const active=document.getElementById('campaignActiveCount');const pending=document.getElementById('campaignPendingCount');const paused=document.getElementById('campaignPausedCount');if(total)total.textContent=String(list.length);if(active)active.textContent=String(Number(statuses.ACTIVE||0));if(pending)pending.textContent=String(Number(statuses.PENDING||0));if(paused)paused.textContent=String(Number(statuses.PAUSED||0));}
function resetDashboardCards(){setPublisherCampaignCount(0);renderCampaignOverviewCards();const total=document.getElementById('totalEarnings');const meta=document.getElementById('earningsMeta');if(total)total.textContent='0.00';if(meta)meta.textContent='Revenue quality summary will appear here.';}
function renderSettingsDomains(websites){
 const box=document.getElementById('domainsList');
 if(!box)return;
 if(!Array.isArray(websites)||!websites.length){
  box.innerHTML=DOMPurify.sanitize('<p>No websites registered yet.</p>');
  return;
 }
 box.innerHTML=websites.map((w)=>{
  const domain=esc(w.domain||w.website_url||'-');
  const verified=w.domain_verified?'Verified':'Pending';
  const status=esc(String(w.status||'PENDING'));
  const code=w.integration_code?`<code>${esc(w.integration_code)}</code>`:'-';
  const sitemap=w.sitemap_url?`<a href="${esc(w.sitemap_url)}" target="_blank" rel="noopener">Sitemap</a>`:'No sitemap';
  return `<div class="payment-method-card"><p><strong>${domain}</strong> | ${verified} | Status: ${status} | Code: ${code} | ${sitemap}</p><div class="action-row"><button class="btn btn-light danger-outline" type="button" data-action="settings-delete-website" data-id="${esc(w.id)}">Unlink Website</button></div></div>`;
 }).join('');
}
function accountDeletionMethodLabel(method){
 if(!method)return 'No default payout method selected';
 if(String(method.type||'').toUpperCase()==='UPI')return `UPI: ${String(method.upi_id||'-')}`;
 return `Bank payout${method.cashfree_beneficiary_id?' linked':' not linked'}`;
}
function renderSettingsAccountDeletion(requestItem){
 const box=document.getElementById('accountDeletionRequestBox');
 const meta=document.getElementById('accountDeletionMeta');
 const cancelBtn=document.getElementById('cancelAccountDeletionBtn');
 const submitBtn=document.getElementById('submitAccountDeletionBtn');
 if(cancelBtn instanceof HTMLButtonElement)cancelBtn.hidden=!(requestItem&&String(requestItem.status||'').toUpperCase()==='PENDING');
 if(submitBtn instanceof HTMLButtonElement)submitBtn.disabled=Boolean(requestItem)&&['PENDING','PROCESSING'].includes(String(requestItem.status||'').toUpperCase());
 if(!box||!meta)return;
 if(!requestItem){
  box.innerHTML=DOMPurify.sanitize('<p class="muted">No account deletion request submitted yet.</p>');
  meta.textContent='Enter your account ID/email and password, then confirm the request.';
  return;
 }
 const status=String(requestItem.status||'PENDING').toUpperCase();
 const payoutMethod=accountDeletionMethodLabel(requestItem.payout_method);
 const note=String(requestItem.admin_note||'').trim();
 const refund=inr(Number(requestItem.refund_amount||requestItem.wallet_balance_snapshot||0));
 const created=formatDate(requestItem.requested_at||requestItem.created_at);
 box.innerHTML=DOMPurify.sanitize(`<div class="payment-method-card"><p class="payment-method-title">Request ${esc(requestItem.id||'-')} | ${pill(status)}</p><p class="subtle">Requested: ${esc(created)} | Refundable wallet snapshot: ${esc(refund)} | Ad credit is spend-only and will be cleared on delete.</p><p class="subtle">Payout method: ${esc(payoutMethod)}</p>${note?`<p class="subtle">${esc(note)}</p>`:''}</div>`);
 meta.textContent=status==='PROCESSING'?'Admin approval started payout settlement. Account deletion will finish after payout confirmation.':status==='APPROVED'?'Account deletion has been approved and completed.':status==='REJECTED'?'Admin rejected this deletion request. Review note above and submit again if needed.':status==='CANCELLED'?'This deletion request was cancelled. You can submit a new one anytime.':'Request is pending admin approval.';
}
function renderSecurityApiKeyStatus(profile,issuedApiKey){
 const box=document.getElementById('securityApiKeyStatus');
 const rotateBtn=document.getElementById('rotateLoginApiKeyBtn');
 const enabled=Boolean(profile&&profile.api_key_2fa_enabled);
 if(rotateBtn instanceof HTMLButtonElement)rotateBtn.disabled=!enabled;
 if(!box)return;
 const last4=String(profile?.login_api_key_last4||profile?.recovery_key_last4||'').trim();
 const createdAt=profile?.login_api_key_created_at||profile?.recovery_key_created_at||null;
 const createdLabel=createdAt?formatDate(createdAt):'-';
 if(!enabled){
  box.innerHTML=DOMPurify.sanitize('<p class="muted">Two-Step Security is currently off. Enable it to issue a login API key for secure sign-in.</p>');
  return;
 }
 box.innerHTML=DOMPurify.sanitize(`<p class="payment-method-title">Two-Step Security is active</p><p class="subtle">Login API key last 4: ${esc(last4||'----')} | Issued: ${esc(createdLabel)}</p>${issuedApiKey?`<p class="subtle"><strong>New Login API Key:</strong></p><code class="code-block">${esc(issuedApiKey)}</code><p class="subtle mt-1">Save this key now. It is required at login and will not be shown again after you leave this page.</p>`:'<p class="subtle">Login now requires email + password + login API key.</p>'}`);
}
function formatFileSize(value){
 const bytes=Math.max(0,Number(value)||0);
 if(!bytes)return 'No file';
 if(bytes>=1024*1024)return `${(bytes/(1024*1024)).toFixed(1)} MB`;
 if(bytes>=1024)return `${Math.round(bytes/1024)} KB`;
 return `${bytes} B`;
}
function renderSettingsSupportTickets(items){
 const box=document.getElementById('supportTicketList');
 if(!box)return;
 const list=Array.isArray(items)?items:[];
 if(!list.length){
  box.innerHTML=DOMPurify.sanitize('<div class="payment-method-card"><p class="muted">No support tickets yet. Submit one when you need help with billing, campaigns, policy, or technical issues.</p></div>');
  return;
 }
 box.innerHTML=list.map((item)=>{
  const ticketId=esc(String(item?.id||'-'));
  const subject=esc(String(item?.subject||'Untitled ticket'));
  const category=esc(String(item?.category||'GENERAL').replace(/_/g,' '));
  const priority=esc(String(item?.priority||'MEDIUM'));
  const status=String(item?.status||'OPEN').toUpperCase();
  const created=esc(formatDate(item?.created_at));
  const reviewed=esc(formatDate(item?.reviewed_at));
  const message=esc(String(item?.message||'').trim());
  let attachmentUrl='';
  try{const url=new URL(String(item?.attachment_url||''),window.location.origin);if(/^https?:$/.test(url.protocol)&&item?.attachment_url)attachmentUrl=url.href;}catch{}
  const attachmentName=esc(String(item?.attachment_name||'Attachment'));
  const attachmentMeta=attachmentUrl?`<a href="${esc(attachmentUrl)}" target="_blank" rel="noopener">Open ${attachmentName}</a> <span class="subtle">(${esc(formatFileSize(item?.attachment_size))})</span>`:'<span class="subtle">No attachment</span>';
  const adminNote=String(item?.admin_note||'').trim();
  const statusText=status==='RESOLVED'||status==='CLOSED'
   ?`Reviewed ${reviewed}`
   :status==='IN_REVIEW'
    ?`In review since ${reviewed}`
    :`Opened ${created}`;
  return `<article class="payment-method-card support-ticket-card"><div class="summary-status-row"><strong>${subject}</strong><div>${pill(status)} <span class="status-chip">${priority}</span></div></div><p class="subtle">Ticket ${ticketId} | Category ${category} | ${statusText}</p><p>${message}</p><div class="support-ticket-meta">${attachmentMeta}</div>${adminNote?`<div class="support-ticket-note"><strong>Admin note:</strong> ${esc(adminNote)}</div>`:''}</article>`;
 }).join('');
 box.querySelectorAll('.support-ticket-card').forEach((card,index)=>{
  const button=document.createElement('button');button.type='button';button.className='btn btn-light';
  button.textContent='Open conversation';button.dataset.supportConversation=String(list[index].id);card.append(button);
 });
}
function openSupportConversation(ticketId,trigger) {
 const dialog=document.createElement('dialog');dialog.className='panel';
 const heading=document.createElement('h2');heading.textContent='Support conversation';
 const status=document.createElement('p');status.setAttribute('role','status');
 const original=document.createElement('p');
 const messages=document.createElement('div');
 const older=document.createElement('button');older.type='button';older.textContent='Load older messages';older.hidden=true;
 const form=document.createElement('form');
 form.hidden=true;
 const label=document.createElement('label');label.textContent='Reply';
 const input=document.createElement('textarea');input.required=true;input.maxLength=4000;label.append(input);
 const send=document.createElement('button');send.type='submit';send.textContent='Send reply';
 const close=document.createElement('button');close.type='button';close.textContent='Close';
 form.append(label,send);dialog.append(heading,status,original,messages,older,form,close);document.body.append(dialog);
 let cursor=null,busy=false,ready=false,requestKey=null,requestBody=null;
 const load=async(reset)=>{
  if(busy)return;busy=true;older.disabled=true;send.disabled=true;status.textContent='Loading conversation…';
  try{
   const query=new URLSearchParams({limit:'20'});if(!reset&&cursor)query.set('cursor',cursor);
   const data=extractData(await request('/api/support/tickets/'+encodeURIComponent(ticketId)+'/messages?'+query));
   if(reset)messages.replaceChildren();
   heading.textContent=data.ticket.subject;original.textContent='Original request: '+data.ticket.message;
   ready=true;
   form.hidden=data.ticket.status==='CLOSED';
   const fragment=document.createDocumentFragment();
   for(const entry of data.messages){
    const item=document.createElement('article');item.className='payment-method-card';
    const meta=document.createElement('small');meta.textContent=(entry.sender_role==='ADMIN'?'Support':entry.sender_role)+' · '+new Date(entry.created_at).toLocaleString();
    const text=document.createElement('p');text.textContent=entry.body;item.append(meta,text);fragment.append(item);
   }
   if(reset)messages.append(fragment);else messages.append(fragment);
   cursor=data.next_cursor;older.hidden=!cursor;status.textContent=messages.children.length?'Status: '+data.ticket.status:'No replies yet. Status: '+data.ticket.status;
  }catch(error){status.textContent=errMsg(error);older.hidden=false;if(reset){ready=false;form.hidden=true;}}
  finally{busy=false;older.disabled=false;send.disabled=!ready;}
 };
 older.addEventListener('click',()=>void load(!cursor));
 form.addEventListener('submit',async event=>{
  event.preventDefault();const body=input.value.trim();if(!body||busy)return;
  if(requestBody!==body){requestBody=body;requestKey=crypto.randomUUID();}
  busy=true;send.disabled=true;status.textContent='Sending reply…';
  try{
   await request('/api/support/tickets/'+encodeURIComponent(ticketId)+'/messages',{method:'POST',body:{body,request_key:requestKey}});
   input.value='';requestKey=requestBody=null;busy=false;await load(true);
  }catch(error){status.textContent=errMsg(error);}
  finally{busy=false;send.disabled=false;}
 });
 close.addEventListener('click',()=>dialog.close());
 dialog.addEventListener('close',()=>{dialog.remove();if(trigger?.isConnected)trigger.focus();},{once:true});
 dialog.showModal();void load(true);
}
document.addEventListener('click',event=>{
 const button=event.target instanceof Element?event.target.closest('[data-support-conversation]'):null;
 if(button)openSupportConversation(button.dataset.supportConversation,button);
});
function setMessage(id,t,er){const el=document.getElementById(id);if(!el)return;el.textContent=t||'';el.style.color=er?'#8b0000':'#1f1f1f';}
function currentApiBaseLabel(){
 const explicit=normalizeCandidate(ACTIVE_API_BASE);
 if(explicit)return explicit;
 if(typeof window!=='undefined'&&window.location&&window.location.origin)return normalizeCandidate(window.location.origin);
 return '(auto)';
}
function setApiStatusMessage(message,isError=false){
 const el=document.getElementById('apiStatusMessage');
 if(!el)return;
 el.textContent=String(message||'');
 el.style.color=isError?'#8b0000':'#4b5563';
}
async function checkApiStatusForAuthPages(){
 if(!document.getElementById('apiStatusMessage'))return;
 setApiStatusMessage(`Checking API: ${currentApiBaseLabel()}`);
 try{
  await request('/health',{auth:false});
  setApiStatusMessage(`API connected: ${currentApiBaseLabel()}`);
 }catch(error){
  setApiStatusMessage(`API connection issue. Check PUBLIC_API_URL and CORS_ORIGINS. (${errMsg(error)})`,true);
 }
}
function isChecked(v){return v===true||v==='true'||v==='on'||v==='1';}
function normalizePlatform(v){const p=String(v||'WEB').toUpperCase();return AD_PLATFORM_VALUES.includes(p)?p:'WEB';}
function allCategories(){return Array.from(new Set([...AD_CATEGORIES.WEB,...AD_CATEGORIES.APP]));}
function categoriesForPlatform(p){
 const raw=String(p||'WEB').toUpperCase();
 if(raw==='ALL')return allCategories();
 return AD_CATEGORIES[normalizePlatform(raw)]||AD_CATEGORIES.WEB;
}
function toCategoryLabel(v){return String(v||'').toLowerCase().replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());}
function toCreativePreferenceLabel(v){const mode=String(v||'BOTH').toUpperCase();if(mode==='IMAGE_ONLY')return 'Image Only';if(mode==='IMAGE_WITH_LINK')return 'Image + Link';return 'Both';}
function populateCategorySelect(select,platform,includeAll){
 if(!select)return;
 const list=categoriesForPlatform(platform);
 const opts=(includeAll?['ALL',...list]:list).map(x=>`<option value="${esc(x)}">${esc(x==='ALL'?'All':toCategoryLabel(x))}</option>`).join('');
 const prev=String(select.value||'');
 select.innerHTML=DOMPurify.sanitize(opts);
 if(prev&&Array.from(select.options).some(o=>o.value===prev))select.value=prev;
}
function splitMoneyAcrossTargets(value,count){
 const totalCents=Math.max(0,Math.round(Number(value||0)*100));
 const parts=Math.max(1,Number(count||1));
 const base=Math.floor(totalCents/parts);
 const remainder=totalCents-(base*parts);
 return Array.from({length:parts},(_,index)=>((base+(index<remainder?1:0))/100));
}
function splitIntegerAcrossTargets(value,count){
 const total=Math.max(0,Math.floor(Number(value||0)));
 const parts=Math.max(1,Number(count||1));
 const base=Math.floor(total/parts);
 const remainder=total-(base*parts);
 return Array.from({length:parts},(_,index)=>(base+(index<remainder?1:0)));
}

function isNetworkFetchError(error){
 if(error instanceof TypeError)return true;
 const message=String(error&&error.message?error.message:error||'');
 return /failed to fetch|networkerror|network request failed/i.test(message);
}
function shouldRetryApiResponse(path,res,contentType,payload){
 const isApiPath=String(path||'').startsWith('/api/');
 if(!isApiPath)return false;
 if([502,503,504].includes(res.status))return true;
 const looksLikeStaticHtml=String(contentType||'').includes('text/html')&&typeof payload==='string';
 if([404,405].includes(res.status)&&looksLikeStaticHtml)return true;
 return false;
}
function shouldAutoLogoutOn401(payload){
 const message=String(payload&&typeof payload==='object'&&'message' in payload?payload.message:'').toLowerCase();
 if(!message)return true;
 return message.includes('invalid or expired token')||message.includes('unauthorized');
}
async function request(path,opt={}){
 const method=opt.method||'GET';
 const canRetry=['GET','HEAD','OPTIONS'].includes(method.toUpperCase());
 const auth=opt.auth!==false;
 const headers={...(opt.headers||{})};
 let body;
 if(opt.body instanceof FormData){body=opt.body;}
 else if(opt.body!==undefined){body=JSON.stringify(opt.body);headers['Content-Type']='application/json';}
 // auth handled by cookies

 const isPublicHost=typeof window!=='undefined'&&!['localhost','127.0.0.1'].includes(String(window.location.hostname||'').toLowerCase());
 const candidateList=USE_SAME_ORIGIN_API?['']:uniqueCandidates([ACTIVE_API_BASE,...API_BASE_CANDIDATES,'']).filter((candidate)=>{
  if(!candidate||!isPublicHost)return true;
  try{
   const parsed=new URL(candidate);
   const host=String(parsed.hostname||'').toLowerCase();
   return host!=='localhost'&&host!=='127.0.0.1';
  }catch{
   return true;
  }
 });
 let lastError=null;

 for(let index=0;index<candidateList.length;index+=1){
  const base=candidateList[index];
  const url=joinApiUrl(base,path);
  try{
   const res=await fetch(url,{method,headers,body,credentials:'include'});
   const contentType=res.headers.get('content-type')||'';
   if(contentType.toLowerCase().includes('text/html')&&(String(path).startsWith('/api/')||path==='/health')){
    const error=new Error('Service temporarily unavailable. Please try again.');
    error.status=502;
    throw error;
   }
   const payload=contentType.includes('application/json')?await res.json():await res.text();

   if(res.status===401&&auth){
    if(shouldAutoLogoutOn401(payload)){
     clearSession();
     navigateReplace('login.html?reason=session_expired');
     throw new Error('Session expired');
    }
    const e=new Error(typeof payload==='object'&&payload&&'message' in payload?payload.message:'Unauthorized');
    e.payload=payload;
    e.status=401;
    throw e;
   }

   if(!res.ok){
    const message=typeof payload==='object'&&payload&&'message' in payload?String(payload.message):`HTTP ${res.status}`;
    const err=new Error(message);
    err.payload=payload;
    err.status=res.status;
    err.apiBase=base;
    if(canRetry&&index<candidateList.length-1&&shouldRetryApiResponse(path,res,contentType,payload)){
     lastError=err;
     continue;
    }
    throw err;
   }

   if(base!==ACTIVE_API_BASE){
    ACTIVE_API_BASE=base;
   }
   return payload;
  }catch(error){
   if(canRetry&&index<candidateList.length-1&&isNetworkFetchError(error)){
    lastError=error;
    continue;
   }
   throw error;
  }
 }

 if(lastError)throw lastError;
 throw new Error('Request failed');
}
const CREATIVE_ASSET_LIBRARY={
 IMAGE:{key:'IMAGE',label:'Static Image',pricingLabel:'Standard pricing',pricingTier:'STANDARD',uploadLimitLabel:'5MB'},
 GIF:{key:'GIF',label:'Animated GIF',pricingLabel:'Motion premium +12%',pricingTier:'MOTION',uploadLimitLabel:'5MB'},
 VIDEO:{key:'VIDEO',label:'Video',pricingLabel:'Premium video +35%',pricingTier:'PREMIUM_VIDEO',uploadLimitLabel:'20MB'},
 TEXT_ONLY:{key:'TEXT_ONLY',label:'Text-only Post',pricingLabel:'Standard pricing',pricingTier:'STANDARD',uploadLimitLabel:'No media upload required'},
};
function normalizeCampaignAssetMode(value){
 return String(value||'').trim().toUpperCase()==='TEXT_ONLY'?'TEXT_ONLY':'MEDIA';
}
function detectCreativeAssetKindFromUrl(value){
 const raw=String(value||'').trim().toLowerCase();
 if(!raw)return 'IMAGE';
 if(raw.startsWith('data:video/'))return 'VIDEO';
 if(raw.startsWith('data:image/gif'))return 'GIF';
 if(/\.(mp4|webm)(\?|#|$)/i.test(raw))return 'VIDEO';
 if(/\.gif(\?|#|$)/i.test(raw))return 'GIF';
 return 'IMAGE';
}
function detectCreativeAssetKindFromFile(file){
 if(!(file instanceof File))return 'IMAGE';
 const type=String(file.type||'').toLowerCase();
 const name=String(file.name||'').toLowerCase();
 if(type.startsWith('video/')||/\.(mp4|webm)$/i.test(name))return 'VIDEO';
 if(type==='image/gif'||/\.gif$/i.test(name))return 'GIF';
 return 'IMAGE';
}
function creativeAssetMeta(kind){
 return CREATIVE_ASSET_LIBRARY[String(kind||'').trim().toUpperCase()]||CREATIVE_ASSET_LIBRARY.IMAGE;
}
function isLikelyVideoAssetUrl(value){
 return detectCreativeAssetKindFromUrl(value)==='VIDEO';
}
async function uploadCampaignMedia(file){
 const maxAttempts=2;
 let lastError=null;
 for(let attempt=1;attempt<=maxAttempts;attempt+=1){
  try{
   const fd=new FormData();
   fd.append('media',file);
   const data=extractData(await request('/api/uploads/media',{method:'POST',body:fd}));
   if(!data?.url)throw new Error('Media upload failed');
   return String(data.url||'').trim();
  }catch(error){
   lastError=error;
   if(attempt<maxAttempts){
    await new Promise((resolve)=>window.setTimeout(resolve,400));
   }
  }
 }
 const reason=errMsg(lastError);
 throw new Error(`Media upload failed. ${reason}. Try JPG/PNG/WEBP/GIF (max 5MB) or MP4/WEBM (max 20MB), or paste a valid public asset URL.`);
}
let PAGE_LOADER_BOOTED=false;
let PAGE_LOADER_HIDE_TIMER=null;
function ensurePageLoader(){
 if(typeof document==='undefined'||!(document.body instanceof HTMLElement))return null;
 let loader=document.getElementById('globalPageLoader');
 if(loader instanceof HTMLElement)return loader;
 loader=document.createElement('div');
 loader.id='globalPageLoader';
 loader.className='page-loader';
 loader.setAttribute('aria-hidden','true');
 loader.innerHTML='<span class="page-loader-progress" aria-hidden="true"></span><span class="page-loader-label" id="pageLoaderText" role="status">Opening page…</span>';
 document.body.appendChild(loader);
 return loader;
}
function setPageLoaderMessage(message){
 const label=document.getElementById('pageLoaderText');
 if(label instanceof HTMLElement)label.textContent=String(message||'Loading secure workspace...');
}
function showPageLoader(message='Loading secure workspace...'){
 const loader=ensurePageLoader();
 if(!(loader instanceof HTMLElement))return;
 if(PAGE_LOADER_HIDE_TIMER){
  window.clearTimeout(PAGE_LOADER_HIDE_TIMER);
  PAGE_LOADER_HIDE_TIMER=null;
 }
 setPageLoaderMessage(message);
 document.body.classList.add('page-loading');
 loader.setAttribute('aria-hidden','false');
 window.requestAnimationFrame(()=>loader.classList.add('is-visible'));
}
function hidePageLoader(delay=140){
 const loader=ensurePageLoader();
 if(!(loader instanceof HTMLElement))return;
 if(PAGE_LOADER_HIDE_TIMER)window.clearTimeout(PAGE_LOADER_HIDE_TIMER);
 PAGE_LOADER_HIDE_TIMER=window.setTimeout(()=>{
  loader.classList.remove('is-visible');
  loader.setAttribute('aria-hidden','true');
  document.body.classList.remove('page-loading');
  PAGE_LOADER_HIDE_TIMER=null;
 },Math.max(0,Number(delay)||0));
}
function bindPageLoader(){
 if(PAGE_LOADER_BOOTED||typeof document==='undefined')return;
 PAGE_LOADER_BOOTED=true;
 const settleLoader=()=>hidePageLoader(160);
 window.addEventListener('load',settleLoader,{once:true});
 window.addEventListener('pageshow',settleLoader);
 document.addEventListener('click',(event)=>{
  const target=event.target;
  if(!(target instanceof Element))return;
  const link=target.closest('a[href]');
  if(!(link instanceof HTMLAnchorElement))return;
  const href=String(link.getAttribute('href')||'').trim();
  if(!href||href.startsWith('#')||link.hasAttribute('download'))return;
  if(link.target&&link.target!=='_self')return;
  let nextUrl;
  try{
   nextUrl=new URL(link.href,window.location.href);
  }catch{
   return;
  }
  if(nextUrl.origin!==window.location.origin)return;
  if(nextUrl.href===window.location.href)return;
  showPageLoader('Opening page...');
 },true);
 document.addEventListener('submit',(event)=>{
  const form=event.target;
  if(!(form instanceof HTMLFormElement))return;
  if((form.method||'GET').toUpperCase()==='DIALOG')return;
  if(String(form.dataset.pageLoader||'').toLowerCase()!=='native')return;
  showPageLoader('Processing request...');
 },true);
}

function normalizeRoleStrict(value){
 const role=String(value||'').trim().toUpperCase();
 if(role==='ADMIN'||role==='ADVERTISER'||role==='PUBLISHER')return role;
 return null;
}
function normalizeRole(value){return normalizeRoleStrict(value)||'PUBLISHER';}
function hasActiveSession(){return Boolean(state.user);}
function currentSessionRole(){return normalizeRoleStrict(state.user&&state.user.role);}
function ensureAuthenticatedSession(){
 if(hasActiveSession())return true;
 navigateReplace('login.html');
 return false;
}
function ensurePublisher(){
 if(!ensureAuthenticatedSession())return false;
 const role=currentSessionRole();
 if(!role){
  clearSession();
  navigateReplace('login.html?reason=session_invalid');
  return false;
 }
 if(!['PUBLISHER','ADVERTISER'].includes(role)){
  redirectToRoleDashboard(role);
  return false;
 }
 return true;
}
function dashboardPathForRole(role){return 'publisher-dashboard.html';}
function redirectToRoleDashboard(role){navigateReplace(dashboardPathForRole(role));}
function ensureAdminSession(){
 if(!ensureAuthenticatedSession())return false;
 const role=currentSessionRole();
 if(role!=='ADMIN'){
  redirectToRoleDashboard(role);
  return false;
 }
 return true;
}
function ensurePageAccess(pageId){
 if(!PROTECTED_PAGES.has(pageId))return true;
 if(!ensureAuthenticatedSession())return false;
 const role=currentSessionRole();
 if(!role){
  clearSession();
  navigateReplace('login.html?reason=session_invalid');
  return false;
 }
 if(ADMIN_ONLY_PAGES.has(pageId)&&role!=='ADMIN'){
  redirectToRoleDashboard(role);
  return false;
 }
 return true;
}
function pill(s){const x=String(s||'PENDING').toUpperCase();return `<span class="status-pill ${x.toLowerCase()}">${esc(x)}</span>`;}
async function copyText(t){if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(t);return;}const el=document.createElement('textarea');el.value=t;document.body.appendChild(el);el.select();document.execCommand('copy');document.body.removeChild(el);} 
function downloadTextFile(filename,text,contentType='text/plain;charset=utf-8'){
 const blob=new Blob([text],{type:contentType});
 const url=URL.createObjectURL(blob);
 const link=document.createElement('a');
 link.href=url;
 link.download=filename||'verification.txt';
 document.body.appendChild(link);
 link.click();
 document.body.removeChild(link);
 setTimeout(()=>URL.revokeObjectURL(url),200);
} 
function setActiveNav(){
 const current=(window.location.pathname.split('/').pop()||'index.html').toLowerCase();
 document.querySelectorAll('.nav-links a').forEach((a)=>{
  a.classList.remove('active');
  const href=String(a.getAttribute('href')||'').trim();
  if(!href||href.startsWith('#')||/^(https?:)?\/\//i.test(href))return;
  const target=pathBasename(href);
  if(target===current)a.classList.add('active');
 });
}
function workspaceNavigationGroups(role){
 const admin=normalizeRole(role)==='ADMIN';
 const inAdmin=admin&&page.startsWith('admin-');
 const items=inAdmin?[
  {href:'admin-dashboard.html',icon:'dashboard',label:'Overview'},
  {href:'admin-users.html',icon:'users',label:'Users'},
  {href:'admin-publisher-queue.html',icon:'queue',label:'Publisher Queue'},
  {href:'admin-campaign-queue.html',icon:'moderation',label:'Campaign Queue'},
  {href:'admin-websites.html',icon:'websites',label:'Websites'},
  {href:'admin-ad-units.html',icon:'inventory',label:'Delivery Rules'},
  {href:'admin-account-deletions.html',icon:'errors',label:'Deletion Queue'},
  {href:'admin-support-tickets.html',icon:'workflows',label:'Support'}
 ]:[
  {href:'publisher-dashboard.html',icon:'dashboard',label:'Dashboard'},
  {href:'websites.html',icon:'websites',label:'Websites'},
  {href:'ad-units.html',icon:'campaigns',label:'Campaigns'},
  {href:'reports.html',icon:'reports',label:'Reports'},
  {href:'payments.html',icon:'payments',label:'Payments'},
  {href:'settings.html',icon:'profile',label:'Profile'}
 ];
 const groups=[{title:inAdmin?'Admin console':'Workspace',items}];
 if(admin)groups.push({title:'Switch workspace',items:[inAdmin
  ?{href:'publisher-dashboard.html',icon:'dashboard',label:'User workspace'}
  :{href:'admin-dashboard.html',icon:'dashboard',label:'Admin console'}]});
 return groups;
}
const APP_SHELL_BREAKPOINT=1100;
const APP_SIDEBAR_PREF_KEY='zynclick:app-sidebar-collapsed';
function buildWorkspaceNavIcon(kind){
 const icons={
  dashboard:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4.75 5.75h6.5v5.5h-6.5zm8 0h6.5v8.5h-6.5zm-8 7h6.5v5.5h-6.5zm8 2h6.5v3.5h-6.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"></path></svg>',
  websites:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3.75c4.56 0 8.25 3.69 8.25 8.25S16.56 20.25 12 20.25 3.75 16.56 3.75 12 7.44 3.75 12 3.75Z" fill="none" stroke="currentColor" stroke-width="1.7"></path><path d="M4.5 12h15m-7.5-7.5c2 2.08 3.1 4.7 3.1 7.5s-1.1 5.42-3.1 7.5m0-15c-2 2.08-3.1 4.7-3.1 7.5s1.1 5.42 3.1 7.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path></svg>',
  campaigns:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m4.75 13.25 10.8-6.15a1.2 1.2 0 0 1 1.8 1.04v7.72a1.2 1.2 0 0 1-1.8 1.04L4.75 10.75v2.5Zm3.5 1.7v3.3a1.5 1.5 0 0 0 3 0v-1.58" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  reports:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 18.25h14M7.5 16v-5.25m4.5 5.25V7.75m4.5 8.25v-3.75" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  payments:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4.75 8.25A2.5 2.5 0 0 1 7.25 5.75h9.5a2.5 2.5 0 0 1 2.5 2.5v7.5a2.5 2.5 0 0 1-2.5 2.5h-9.5a2.5 2.5 0 0 1-2.5-2.5z" fill="none" stroke="currentColor" stroke-width="1.7"></path><path d="M15.75 12h.01M4.75 9.75h14.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path></svg>',
  profile:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 12.25a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6.25 6c.75-2.6 3.18-4.25 6.25-4.25s5.5 1.65 6.25 4.25" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  workflows:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6.5h5.5m-5.5 11h5.5m1-10.5h5.5v5.5m-5.5 5.5h5.5v-5.5m-11-6a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Zm0 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Zm7-5.5h-2.5a3 3 0 0 1-3-3V8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  errors:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 4.75 7.25 12.5a1 1 0 0 1-.87 1.5H5.62a1 1 0 0 1-.87-1.5L12 4.75Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"></path><path d="M12 9v4.25m0 3h.01" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path></svg>',
  policies:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7.75 5.75h8.5a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-8.5a2 2 0 0 1-2-2v-8.5a2 2 0 0 1 2-2Zm2 3h4.5m-4.5 3h4.5m-4.5 3h2.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  users:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 11.75a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5Zm6 1.5a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5Zm-10 5c.55-2 2.4-3.25 4.75-3.25s4.2 1.25 4.75 3.25m.75-.25c.38-1.35 1.64-2.25 3.25-2.25s2.87.9 3.25 2.25" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  queue:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 6.75h8m-8 5h8m-8 5h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path><path d="M5.75 6.75h.01m0 5h.01m0 5h.01" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"></path></svg>',
  moderation:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 4.75 6.25 7v4.9c0 3.37 2.32 6.43 5.75 7.35 3.43-.92 5.75-3.98 5.75-7.35V7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"></path><path d="m9.7 12.1 1.55 1.55 3.1-3.35" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  inventory:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 4.75 7 3.8-7 3.8-7-3.8zm-7 7.6 7 3.8 7-3.8m-14 3.8 7 3.8 7-3.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
  tickets:'<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6.75 7.25h10.5a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5H6.75a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5Zm3 3h4.5m-4.5 3h6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path><path d="M9 5.25v2m6-2v2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path></svg>',
 };
 return `<span class="nav-icon" data-kind="${kind}" aria-hidden="true">${icons[kind]||icons.dashboard}</span>`;
}
function workspaceBrandMarkup(){
 return `<span class="brand-mark brand-mark-integrated"><img src="${BRAND_MARK_ASSET}" alt="" width="20" height="20" loading="eager"></span><span class="brand-text brand-text-integrated"><span class="brand-text-main">Zyn</span><span class="brand-text-accent">Click</span></span>`;
}
function applyWorkspaceBrand(brand){
 if(!(brand instanceof HTMLAnchorElement))return;
 brand.classList.add('brand-with-mark');
 brand.innerHTML=DOMPurify.sanitize(workspaceBrandMarkup());
}
function pageChromeMeta(pageId,role){
 const normalizedRole=normalizeRole(role);
 const roleLabel=normalizedRole==='ADMIN'?'Admin Console':'Workspace';
 const metaMap={
  'publisher-dashboard':{kicker:'Publisher Workspace',title:'Dashboard',description:'Track onboarding status, next actions, and revenue readiness from one control surface.'},
  'websites':{kicker:'Publisher Workspace',title:'Websites',description:'Manage onboarding, verification, install activation, and live site inventory with less scrolling.'},
  'ad-units':{kicker:'Publisher Workspace',title:'Campaigns',description:'Launch advertiser campaigns, build creatives, and monitor live campaign inventory in one studio.'},
  'reports':{kicker:'Publisher Workspace',title:'Reports',description:'Review delivery, CTR, revenue, and performance trends with filtered reporting.'},
  'payments':{kicker:'Publisher Workspace',title:'Payments',description:'Manage balance integrity, payout methods, deposits, withdrawals, and transaction history.'},
  'settings':{kicker:normalizedRole==='ADMIN'?'Admin Profile':'Account Center',title:'Profile & Settings',description:'Update identity, security, compliance, policies, and account actions from one profile workspace.'},
  'workflow-center':{kicker:roleLabel,title:'Workflows',description:'Use guided setup and recovery playbooks only when operational help is needed.'},
  'workflow-detail':{kicker:roleLabel,title:'Workflow Detail',description:'Focus on one workflow at a time with only the operational steps needed for the current task.'},
  'error-center':{kicker:roleLabel,title:'Errors & Resolution',description:'Review only actionable errors, recovery paths, and live fix guidance.'},
  'help-feedback':{kicker:roleLabel,title:'Help & Feedback',description:'Use one clean page for website setup instructions and product feedback.'},
  'admin-dashboard':{kicker:'Admin Console',title:'Dashboard',description:'Monitor platform health, moderation queues, and high-priority operational signals.'},
  'admin-users':{kicker:'Admin Console',title:'Users',description:'Search accounts, review user state, and manage access controls without leaving the admin workspace.'},
  'admin-publishers':{kicker:'Admin Console',title:'Publisher Queue',description:'Review publisher approvals, risk checks, and onboarding backlog.'},
  'admin-campaigns':{kicker:'Admin Console',title:'Campaign Queue',description:'Moderate campaign approvals, policy blocks, and settlement-sensitive actions.'},
  'admin-websites':{kicker:'Admin Console',title:'Websites',description:'Inspect live and pending websites, verification state, and delivery readiness.'},
  'admin-ad-units':{kicker:'Admin Console',title:'Delivery Rules',description:'Review delivery rules, live matching coverage, and serving state.'},
  'admin-account-deletions':{kicker:'Admin Console',title:'Deletion Queue',description:'Approve or reject account deletion requests with payout visibility and refund state.'},
  'admin-support-tickets':{kicker:'Admin Console',title:'Support Tickets',description:'Review user complaints, attachments, ticket status, and cleanup actions from one admin queue.'},
  'policy':{kicker:roleLabel,title:'Policies',description:'Open policy references without leaving the authenticated workspace.'},
 };
 const fallbackTitle=(document.querySelector('main h1, main h2, main h3')?.textContent||'Workspace').trim()||'Workspace';
 return metaMap[pageId]||{kicker:roleLabel,title:fallbackTitle,description:'Use the sidebar to move between primary workspace areas and only open support pages when needed.'};
}
function normalizeUiLanguage(value){
 const raw=String(value||'').trim().toLowerCase();
 if(POPULAR_UI_LANGUAGE_CODES.has(raw))return raw;
 const primary=raw.split('-')[0];
 if(POPULAR_UI_LANGUAGE_CODES.has(primary))return primary;
 return 'en';
}
function getPreferredUiLanguage(){
 try{
  const stored=normalizeUiLanguage(window.localStorage.getItem(STORAGE_KEYS.language));
  if(stored!=='en'||String(window.localStorage.getItem(STORAGE_KEYS.language)||'').trim())return stored;
 }catch{}
 if(typeof navigator!=='undefined'){
  const candidates=Array.isArray(navigator.languages)&&navigator.languages.length?navigator.languages:[navigator.language];
  for(const candidate of candidates){
   const normalized=normalizeUiLanguage(candidate);
   if(POPULAR_UI_LANGUAGE_CODES.has(normalized))return normalized;
  }
 }
 return 'en';
}
function translateUi(key,fallback=''){
 return UI_TRANSLATIONS.en[key]||fallback||key;
}
function buildLanguageOptionsMarkup(selectedCode){
 const active=normalizeUiLanguage(selectedCode);
 return POPULAR_UI_LANGUAGES.map((item)=>`<option value="${esc(item.code)}"${item.code===active?' selected':''}>${esc(item.label)}</option>`).join('');
}
function applyLanguageDirection(language){
 const normalized=normalizeUiLanguage(language);
 document.documentElement.lang=normalized;
 document.documentElement.dir=RTL_UI_LANGUAGES.has(normalized)?'rtl':'ltr';
}
function normalizeTranslationSample(value){
 return String(value||'').replace(/\s+/g,' ').trim();
}
function shouldTranslateSample(value){
 const sample=normalizeTranslationSample(value);
 if(!sample||sample.length>FULL_SITE_I18N_MAX_TEXT_LENGTH)return false;
 if(!/[A-Za-z]/.test(sample))return false;
 if(/^(https?:\/\/|www\.|mailto:)/i.test(sample))return false;
 if(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(sample))return false;
 if(/^[-+]?[\d\s.,:%/()]+$/.test(sample))return false;
 if(/^[A-Z0-9_-]{6,}$/.test(sample))return false;
 if(/^[a-f0-9]{16,}$/i.test(sample))return false;
 if(/[\\/]{2,}/.test(sample)&&/\.[a-z]{2,}/i.test(sample))return false;
 return true;
}
function isNoTranslateElement(element){
 if(!(element instanceof Element))return true;
 if(element.closest('[data-no-translate],[translate=\"no\"],.no-translate,.notranslate'))return true;
 const tag=String(element.tagName||'').toLowerCase();
 if(['script','style','noscript','iframe','svg','path','code','pre','textarea'].includes(tag))return true;
 return Boolean(element.closest('script,style,noscript,iframe,svg,code,pre,textarea'));
}
function getTextNodeOriginal(node){
 const cached=DOM_TRANSLATION_SOURCE_TEXT.get(node);
 if(typeof cached==='string')return cached;
 const original=String(node.nodeValue||'');
 DOM_TRANSLATION_SOURCE_TEXT.set(node,original);
 return original;
}
function getElementAttributeOriginal(element,attribute){
 let cache=DOM_TRANSLATION_ATTRIBUTE_SOURCE.get(element);
 if(!cache){
  cache={};
  DOM_TRANSLATION_ATTRIBUTE_SOURCE.set(element,cache);
 }
 if(typeof cache[attribute]==='string')return cache[attribute];
 const original=attribute==='value'&&'value' in element?String(element.value||''):String(element.getAttribute(attribute)||'');
 cache[attribute]=original;
 return original;
}
function restoreOriginalLanguageContent(root=document.body){
 if(!(root instanceof Element||root===document.body||root===document.documentElement))return;
 DOM_TRANSLATION_MUTATION_LOCK=true;
 try{
  const scope=root instanceof Element?root:document.body;
  const walker=document.createTreeWalker(scope,NodeFilter.SHOW_TEXT);
  let textNode=walker.nextNode();
  while(textNode){
   const node=textNode;
   const original=DOM_TRANSLATION_SOURCE_TEXT.get(node);
   if(typeof original==='string'&&node.nodeValue!==original)node.nodeValue=original;
   textNode=walker.nextNode();
  }
  const attrSelector='[placeholder],[title],[aria-label],[alt],input[type=\"button\"],input[type=\"submit\"],input[type=\"reset\"]';
  const attrElements=[];
  if(scope instanceof Element&&scope.matches(attrSelector))attrElements.push(scope);
  attrElements.push(...Array.from(scope.querySelectorAll(attrSelector)));
  attrElements.forEach((element)=>{
   const cache=DOM_TRANSLATION_ATTRIBUTE_SOURCE.get(element);
   if(!cache)return;
   Object.entries(cache).forEach(([attribute,original])=>{
    if(attribute==='value'&&'value' in element)element.value=original;
    else element.setAttribute(attribute,original);
   });
  });
  const originalTitle=String(document.documentElement.dataset.i18nTitleOriginal||'').trim();
  if(originalTitle)document.title=originalTitle;
 }finally{
  DOM_TRANSLATION_MUTATION_LOCK=false;
 }
}
function translationCacheKey(language,text){
 return `${normalizeUiLanguage(language)}::${text}`;
}
function getCachedClientTranslation(language,text){
 const key=translationCacheKey(language,text);
 return DOM_TRANSLATION_CACHE.has(key)?DOM_TRANSLATION_CACHE.get(key):null;
}
function setCachedClientTranslation(language,text,value){
 DOM_TRANSLATION_CACHE.set(translationCacheKey(language,text),value);
}
function collectTranslatableEntries(root=document.body){
 const scope=root instanceof Element?root:document.body;
 const entries=[];
 const uniqueTexts=new Set();
 if(!(scope instanceof Element))return {entries,uniqueTexts};
 const walker=document.createTreeWalker(scope,NodeFilter.SHOW_TEXT);
 let next=walker.nextNode();
 while(next){
  const node=next;
  const parent=node.parentElement;
  if(parent&&!isNoTranslateElement(parent)){
   const original=getTextNodeOriginal(node);
   const sample=normalizeTranslationSample(original);
   if(shouldTranslateSample(sample)){
    entries.push({kind:'text',node,original,sample});
    uniqueTexts.add(sample);
   }
  }
  next=walker.nextNode();
 }
 const attrSelector='[placeholder],[title],[aria-label],[alt],input[type=\"button\"],input[type=\"submit\"],input[type=\"reset\"]';
 const candidates=[];
 if(scope.matches(attrSelector))candidates.push(scope);
 candidates.push(...Array.from(scope.querySelectorAll(attrSelector)));
 candidates.forEach((element)=>{
  if(isNoTranslateElement(element))return;
  ['placeholder','title','aria-label','alt'].forEach((attribute)=>{
   if(!element.hasAttribute(attribute))return;
   const original=getElementAttributeOriginal(element,attribute);
   const sample=normalizeTranslationSample(original);
   if(!shouldTranslateSample(sample))return;
   entries.push({kind:'attr',element,attribute,original,sample});
   uniqueTexts.add(sample);
  });
  if(element instanceof HTMLInputElement&&['button','submit','reset'].includes(String(element.type||'').toLowerCase())){
   const original=getElementAttributeOriginal(element,'value');
   const sample=normalizeTranslationSample(original);
   if(!shouldTranslateSample(sample))return;
   entries.push({kind:'attr',element,attribute:'value',original,sample});
   uniqueTexts.add(sample);
  }
 });
 return {entries,uniqueTexts};
}
function mergeTranslatedText(original,translated){
 const leading=(String(original||'').match(/^\s*/) || [''])[0];
 const trailing=(String(original||'').match(/\s*$/) || [''])[0];
 return `${leading}${translated}${trailing}`;
}
async function fetchTranslationBatch(language,texts){
 if(!texts.length)return {};
 const payload=extractData(await request(FULL_SITE_I18N_ENDPOINT,{auth:false,method:'POST',body:{language,texts}}));
 return payload&&typeof payload.translations==='object'&&payload.translations?payload.translations:{};
}
async function ensureClientTranslations(language,samples){
 const missing=[];
 const normalizedLanguage=normalizeUiLanguage(language);
 samples.forEach((sample)=>{
  if(getCachedClientTranslation(normalizedLanguage,sample)!==null)return;
  missing.push(sample);
 });
 let index=0;
 while(index<missing.length){
  const batch=[];
  let totalCharacters=0;
  while(index<missing.length&&batch.length<FULL_SITE_I18N_BATCH_SIZE){
   const nextText=missing[index];
   const nextLength=String(nextText||'').length;
   if(batch.length>0&&totalCharacters+nextLength>FULL_SITE_I18N_MAX_BATCH_CHARACTERS)break;
   batch.push(nextText);
   totalCharacters+=nextLength;
   index+=1;
  }
  if(!batch.length){
   index+=1;
   continue;
  }
  try{
   const translations=await fetchTranslationBatch(normalizedLanguage,batch);
   batch.forEach((sample)=>{
    const translated=String(translations[sample]||sample).trim()||sample;
     setCachedClientTranslation(normalizedLanguage,sample,translated);
   });
  }catch{
   batch.forEach((sample)=>setCachedClientTranslation(normalizedLanguage,sample,sample));
  }
 }
}
async function translateDomIntoLanguage(language,root=document.body){
 const normalizedLanguage=normalizeUiLanguage(language);
 if(normalizedLanguage==='en'){
  restoreOriginalLanguageContent(root);
  return;
 }
 const titleOriginal=String(document.documentElement.dataset.i18nTitleOriginal||document.title||'').trim();
 if(titleOriginal&&!document.documentElement.dataset.i18nTitleOriginal){
  document.documentElement.dataset.i18nTitleOriginal=titleOriginal;
 }
 const {entries,uniqueTexts}=collectTranslatableEntries(root);
 if(titleOriginal&&shouldTranslateSample(titleOriginal))uniqueTexts.add(titleOriginal);
 const samples=Array.from(uniqueTexts);
 if(!samples.length)return;
 await ensureClientTranslations(normalizedLanguage,samples);
 if(normalizedLanguage!==normalizeUiLanguage(state.uiLanguage))return;
 DOM_TRANSLATION_MUTATION_LOCK=true;
 try{
  entries.forEach((entry)=>{
   const translated=String(getCachedClientTranslation(normalizedLanguage,entry.sample)||entry.sample).trim()||entry.sample;
   const nextValue=mergeTranslatedText(entry.original,translated);
   if(entry.kind==='text'){
    if(entry.node.nodeValue!==nextValue)entry.node.nodeValue=nextValue;
    return;
   }
   if(entry.attribute==='value'&&'value' in entry.element){
    if(entry.element.value!==translated)entry.element.value=translated;
    return;
   }
   if(entry.element.getAttribute(entry.attribute)!==translated)entry.element.setAttribute(entry.attribute,translated);
  });
  if(titleOriginal){
   const translatedTitle=String(getCachedClientTranslation(normalizedLanguage,titleOriginal)||titleOriginal).trim()||titleOriginal;
   document.title=translatedTitle;
  }
 }finally{
  DOM_TRANSLATION_MUTATION_LOCK=false;
 }
}
function scheduleDomTranslation(root=document.body){
 if(typeof document==='undefined')return;
 if(DOM_TRANSLATION_TIMER)window.clearTimeout(DOM_TRANSLATION_TIMER);
 DOM_TRANSLATION_TIMER=window.setTimeout(async ()=>{
  DOM_TRANSLATION_TIMER=null;
  const requestId=++DOM_TRANSLATION_REQUEST_ID;
  const language=normalizeUiLanguage(state.uiLanguage||getPreferredUiLanguage());
  if(language==='en'){
   restoreOriginalLanguageContent(document.body);
   return;
  }
  await translateDomIntoLanguage(language,root);
  if(requestId!==DOM_TRANSLATION_REQUEST_ID)return;
 },90);
}
function ensureDomTranslationObserver(){
 if(DOM_TRANSLATION_OBSERVER||typeof MutationObserver==='undefined'||!document.body)return;
 DOM_TRANSLATION_OBSERVER=new MutationObserver((mutations)=>{
  if(DOM_TRANSLATION_MUTATION_LOCK)return;
  const shouldRefresh=mutations.some((mutation)=>{
   if(mutation.type==='characterData')return true;
   if(mutation.type==='childList'&&(mutation.addedNodes.length||mutation.removedNodes.length))return true;
   return false;
  });
  if(shouldRefresh)scheduleDomTranslation(document.body);
 });
 DOM_TRANSLATION_OBSERVER.observe(document.body,{childList:true,subtree:true,characterData:true});
}
function setPreferredUiLanguage(value){
 const normalized=normalizeUiLanguage(value);
 state.uiLanguage=normalized;
 try{
  window.localStorage.setItem(STORAGE_KEYS.language,normalized);
 }catch{}
 applyUiLanguage();
}
function applyUiLanguage(){
 if(typeof document==='undefined')return;
 const normalized=normalizeUiLanguage(state.uiLanguage||getPreferredUiLanguage());
 state.uiLanguage=normalized;
 applyLanguageDirection(normalized);
  updateShellPageMeta();
  if(hasActiveSession()){
   ensureProfileMenuUI();
   ensureNotificationUI();
  }
  if(ADMIN_USER_PROFILE_CACHE&&!document.getElementById('adminUserProfileModal')?.classList.contains('hidden')){
   renderAdminUserProfileModal(ADMIN_USER_PROFILE_CACHE);
  }
  ensureDomTranslationObserver();
  scheduleDomTranslation(document.body);
}
function currentUserDisplayName(){
 return String(state.user?.name||state.user?.email||'ZynClick User').trim()||'ZynClick User';
}
function currentUserShortRole(){
 const role=normalizeRole(state.user?.role);
 if(role==='ADMIN')return 'Admin';
 if(role==='ADVERTISER')return 'Advertiser';
 return 'Publisher';
}
function currentUserInitials(){
 const source=currentUserDisplayName();
 const parts=source.split(/[\s@._-]+/).filter(Boolean);
 const initials=(parts.slice(0,2).map((part)=>part.charAt(0).toUpperCase()).join('')||source.slice(0,2).toUpperCase()).slice(0,2);
 return initials||'VA';
}
function buildTopbarBellIcon(){
 return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3.5a4.4 4.4 0 0 0-4.4 4.4v1.35c0 1.24-.38 2.45-1.08 3.47l-.78 1.12a1.15 1.15 0 0 0 .95 1.8h10.78a1.15 1.15 0 0 0 .95-1.8l-.78-1.12a6.02 6.02 0 0 1-1.08-3.47V7.9A4.4 4.4 0 0 0 12 3.5Z" fill="rgba(255,255,255,0.92)" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path><path d="M9.9 18.3a2.25 2.25 0 0 0 4.2 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path><circle class="notif-badge" cx="18.2" cy="6.1" r="2.3"></circle></svg>';
}
async function performUserLogout(){
 if(!confirm('Are you sure you want to logout?'))return;
 try{
  await request('/api/auth/logout',{method:'POST',auth:false});
 }catch{toast('Sign out failed. Please try again.');return;}
 clearSession();
 navigateReplace('login.html');
}
function closeAppSidebar(){
 document.body.classList.remove('app-sidebar-open');
}
function workspaceTabStorageKey(){
 return `zynclick:workspace-tab:${page}`;
}
function isShellEligiblePage(pageId){
 return PROTECTED_PAGES.has(pageId);
}
function hideWorkspaceFooters(){
 document.querySelectorAll('.site-footer').forEach((node)=>node.remove());
}
function updateShellPageMeta(){
 const titleNode=document.querySelector('.app-topbar-page');
 if(!(titleNode instanceof HTMLElement))return;
 const meta=pageChromeMeta(page,currentSessionRole());
 titleNode.textContent=meta.title;
}
function closeWorkspaceOverlays(){
 openProfilePanel(false);
 openNotificationPanel(false);
 closeAppSidebar();
}
function syncPageIdentity(pageId){
 page=String(pageId||'').trim().toLowerCase();
 document.body.dataset.page=page;
 configureProtectedNavigation();
 updateShellPageMeta();
}
function bindPolicySectionLinks(){
 const reveal=()=>{
  let id;
  try{id=decodeURIComponent(window.location.hash.slice(1));}catch{return;}
  if(!id)return;
  const target=document.getElementById(id);
  if(!target)return;
  let parent=target.parentElement;
  while(parent){if(parent.tagName==='DETAILS')parent.open=true;parent=parent.parentElement;}
  target.scrollIntoView();
 };
 window.addEventListener('hashchange',reveal);
 if(window.location.hash)window.requestAnimationFrame(reveal);
}
function bindCurrentPage(){
 if(page==='home'){
  if(document.body.classList.contains('landing-page'))return bindHomePage();
  return;
 }
 if(AUTH_PAGES.has(page)){
  if(document.body.classList.contains('landing-page'))bindHomePage();
  return page==='login'?bindLoginPage():bindSignupPage();
 }
 if(page==='password-recovery')return bindPasswordRecoveryPage();
 if(page==='policy'){bindPolicySectionLinks();return bindHomePage();}
 if(PROTECTED_PAGES.has(page)){
  refreshSessionIfNeeded(false).catch(()=>{});
  startSessionHeartbeat();
 }
 if(page==='admin-dashboard')return bindAdminDashboard();
 if(page==='admin-users')return bindAdminUsersPage();
 if(page==='admin-publishers')return bindAdminPublishersPage();
 if(page==='admin-campaigns')return bindAdminCampaignsPage();
 if(page==='admin-websites')return bindAdminWebsitesPage();
 if(page==='admin-ad-units')return bindAdminAdUnitsPage();
 if(page==='admin-account-deletions')return bindAdminAccountDeletionsPage();
 if(page==='admin-support-tickets')return bindAdminSupportTicketsPage();
 if(page==='publisher-dashboard')return bindPublisherDashboard();
 if(page==='websites')return bindWebsitesPage();
 if(page==='inventory')return bindInventoryPage();
 if(page==='ad-units')return bindAdUnitsPage();
 if(page==='reports')return bindReportsPage();
 if(page==='payments')return bindPaymentsPage();
 if(page==='settings')return bindSettingsPage();
 if(page==='help-feedback')return bindHelpFeedbackPage();
 if(page==='workflow-center'||page==='workflow-detail'||page==='error-center')return bindWorkflowStaticPage();
}
function isAppShellNavigableLink(anchor,event){
 if(!document.body.classList.contains('app-shell-active'))return false;
 if(!(anchor instanceof HTMLAnchorElement))return false;
 if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return false;
 if(anchor.target&&anchor.target!=='_self')return false;
 if(anchor.hasAttribute('download'))return false;
 const href=String(anchor.getAttribute('href')||'').trim();
 if(!href||href.startsWith('#')||href.startsWith('javascript:')||href.startsWith('mailto:'))return false;
 let url;
 try{
  url=new URL(anchor.href,window.location.href);
 }catch{
  return false;
 }
 if(url.origin!==window.location.origin)return false;
 const basename=pathBasename(url.pathname);
 if(!basename||!basename.endsWith('.html'))return false;
 return true;
}
async function navigateAppShell(urlLike,options={}){
 const url=urlLike instanceof URL?urlLike:new URL(String(urlLike||''),window.location.href);
 const targetHref=url.href;
 if(targetHref===window.location.href&&!options.force)return false;
 if(appShellNavigationInFlight)return appShellNavigationInFlight.promise;
 const navigationPromise=(async()=>{
  showPageLoader('Loading workspace...');
  const response=await fetch(targetHref,{method:'GET',headers:{'X-Requested-With':'ZynClick-App-Shell'}});
  if(!response.ok)throw new Error(`Navigation failed (${response.status})`);
  const html=await response.text();
  const nextDoc=new DOMParser().parseFromString(html,'text/html');
  const nextBody=nextDoc.querySelector('body');
  const nextMain=nextDoc.querySelector('main');
  const nextPage=String(nextBody?.dataset?.page||'').trim().toLowerCase();
  if(!(nextMain instanceof HTMLElement)||!nextPage||!isShellEligiblePage(nextPage)){
   throw new Error('Target page is not available for in-app navigation.');
  }
  if(!ensurePageAccess(nextPage))return false;
  stopPageAutoRefresh();
  closeWorkspaceOverlays();
  document.body.classList.add('app-shell-loading');
  try{
   const currentMain=document.querySelector('.app-main > main, main');
   if(!(currentMain instanceof HTMLElement))throw new Error('Current workspace container is unavailable.');
   const importedMain=document.importNode(nextMain,true);
   importedMain.classList.add('app-content');
   currentMain.replaceWith(importedMain);
   hideWorkspaceFooters();
   syncPageIdentity(nextPage);
   document.title=String(nextDoc.title||document.title);
   document.documentElement.dataset.i18nTitleOriginal=document.title;
   if(options.replaceState)window.history.replaceState({page:nextPage},'',targetHref);
   else window.history.pushState({page:nextPage},'',targetHref);
   setActiveNav();
   bindSupportContacts();
   scheduleNonCriticalUiTask(()=>annotateResponsiveTables(importedMain),60);
   scheduleNonCriticalUiTask(()=>bindMotionElements(),120);
   bindCurrentPage();
   scheduleDomTranslation(importedMain);
   window.scrollTo(0,0);
   return true;
  }finally{
   document.body.classList.remove('app-shell-loading');
   hidePageLoader(100);
  }
 })();
 appShellNavigationInFlight={href:targetHref,promise:navigationPromise};
 try{
  return await navigationPromise;
 }finally{
  if(appShellNavigationInFlight?.href===targetHref)appShellNavigationInFlight=null;
 }
}
function bindAppShellNavigation(){
 if(!document.body.classList.contains('app-shell-active'))return;
 if(!appShellNavigationBound){
  appShellNavigationBound=true;
  document.addEventListener('click',(event)=>{
   const target=event.target;
   if(!(target instanceof Element))return;
   const anchor=target.closest('a[href]');
   if(!isAppShellNavigableLink(anchor,event))return;
   const url=new URL(anchor.href,window.location.href);
   event.preventDefault();
   navigateAppShell(url).catch(()=>{window.location.assign(url.href);});
  });
 }
 if(appShellPopstateBound)return;
 appShellPopstateBound=true;
 window.addEventListener('popstate',()=>{
  if(!document.body.classList.contains('app-shell-active'))return;
  navigateAppShell(window.location.href,{replaceState:true,force:true}).catch(()=>{window.location.reload();});
 });
}
function clearAppShellPreload(){
 document.documentElement.classList.remove('app-shell-preload');
}
function setupAppShell(){
 const shellEligible=PROTECTED_PAGES.has(page);
 if(!shellEligible)return;
 if(document.body.classList.contains('app-shell-active'))return;
 const header=document.querySelector('.site-header');
 const main=document.querySelector('main');
 if(!(header instanceof HTMLElement)||!(main instanceof HTMLElement))return;
 const role=currentSessionRole();
 const meta=pageChromeMeta(page,role);
 const dashboardHref=toAppPath('publisher-dashboard.html');
 const shell=document.createElement('div');
 shell.className='app-shell';
 const appMain=document.createElement('div');
 appMain.className='app-main';
 const topbar=document.createElement('div');
 topbar.className='app-topbar';
 topbar.innerHTML=DOMPurify.sanitize(`<div class="app-topbar-left"><button id="appSidebarToggle" class="app-sidebar-toggle" type="button" aria-label="Toggle sidebar" aria-expanded="false"><span></span><span></span><span></span></button><div class="app-topbar-context"><a class="brand app-topbar-brand brand-with-mark" href="${esc(dashboardHref)}" aria-label="ZynClick workspace home">${workspaceBrandMarkup()}</a><p class="app-topbar-page">${esc(meta.title)}</p></div></div><div id="appTopbarActions" class="app-topbar-actions"></div>`);
 const backdrop=document.createElement('button');
 backdrop.type='button';
 backdrop.className='app-shell-backdrop';
 backdrop.setAttribute('aria-label','Close sidebar');
 const parent=header.parentNode;
 if(!parent)return;
 parent.insertBefore(shell,header);
 shell.appendChild(topbar);
 shell.appendChild(header);
 shell.appendChild(appMain);
 shell.appendChild(backdrop);
 appMain.appendChild(main);
 hideWorkspaceFooters();
 header.classList.add('app-sidebar');
 main.classList.add('app-content');
 document.body.classList.add('app-shell-active');
 clearAppShellPreload();
 try{
  if(window.innerWidth>APP_SHELL_BREAKPOINT&&window.localStorage.getItem(APP_SIDEBAR_PREF_KEY)==='1'){
   document.body.classList.add('app-sidebar-collapsed');
  }
 }catch{}
 const sidebarToggle=topbar.querySelector('#appSidebarToggle');
 if(sidebarToggle instanceof HTMLButtonElement){
  const syncExpanded=()=>{
   const desktopViewport=window.innerWidth>APP_SHELL_BREAKPOINT;
   const sidebarVisible=desktopViewport?!document.body.classList.contains('app-sidebar-collapsed'):document.body.classList.contains('app-sidebar-open');
   sidebarToggle.setAttribute('aria-expanded',sidebarVisible?'true':'false');
  };
  const syncSidebarViewportState=()=>{
   if(window.innerWidth>APP_SHELL_BREAKPOINT){
    try{
     if(window.localStorage.getItem(APP_SIDEBAR_PREF_KEY)==='1')document.body.classList.add('app-sidebar-collapsed');
     else document.body.classList.remove('app-sidebar-collapsed');
    }catch{}
    closeAppSidebar();
   }else{
    document.body.classList.remove('app-sidebar-collapsed');
   }
  };
  const persistCollapsedState=()=>{
   try{
    window.localStorage.setItem(APP_SIDEBAR_PREF_KEY,document.body.classList.contains('app-sidebar-collapsed')?'1':'0');
   }catch{}
  };
  sidebarToggle.addEventListener('click',()=>{
   if(window.innerWidth>APP_SHELL_BREAKPOINT){
    document.body.classList.toggle('app-sidebar-collapsed');
    persistCollapsedState();
   }else{
    document.body.classList.remove('app-sidebar-collapsed');
    document.body.classList.toggle('app-sidebar-open');
   }
   syncExpanded();
  });
  window.addEventListener('resize',()=>{
   syncSidebarViewportState();
   syncExpanded();
  });
  syncSidebarViewportState();
  syncExpanded();
 }
 header.querySelectorAll('.nav-links a').forEach((link)=>link.addEventListener('click',()=>{if(window.innerWidth<=APP_SHELL_BREAKPOINT)closeAppSidebar();}));
 backdrop.addEventListener('click',()=>closeAppSidebar());
 bindAppShellNavigation();
}
function openProfilePanel(open){
 const panel=document.getElementById('profilePanel');
 const toggle=document.getElementById('profileMenuBtn');
 if(!(panel instanceof HTMLElement)||!(toggle instanceof HTMLButtonElement))return;
 if(open){
  const notifPanel=document.getElementById('notifPanel');
  const notifToggle=document.getElementById('notifToggleBtn');
  if(notifPanel instanceof HTMLElement)notifPanel.hidden=true;
  if(notifToggle instanceof HTMLButtonElement)notifToggle.setAttribute('aria-expanded','false');
 }
 panel.hidden=!open;
 toggle.setAttribute('aria-expanded',open?'true':'false');
}
function ensureProfileMenuUI(){
 if(!hasActiveSession())return;
 const host=document.getElementById('appTopbarActions');
 if(!(host instanceof HTMLElement))return;
 let toggle=document.getElementById('profileMenuBtn');
 if(!(toggle instanceof HTMLButtonElement)){
  toggle=document.createElement('button');
  toggle.id='profileMenuBtn';
  toggle.type='button';
  toggle.className='app-profile-toggle';
  toggle.setAttribute('aria-label','Open profile menu');
  toggle.setAttribute('aria-expanded','false');
  host.appendChild(toggle);
 }
 let panel=document.getElementById('profilePanel');
 if(!(panel instanceof HTMLElement)){
  panel=document.createElement('section');
  panel.id='profilePanel';
  panel.className='profile-panel';
  panel.hidden=true;
  document.body.appendChild(panel);
 }
 toggle.setAttribute('aria-label',translateUi('profile_settings','Open profile menu'));
 toggle.innerHTML=DOMPurify.sanitize(`<span class="app-profile-avatar">${esc(currentUserInitials())}</span><span class="app-profile-meta"><strong>${esc(currentUserDisplayName())}</strong><small>${esc(currentUserShortRole())}</small></span>`);
 panel.innerHTML=DOMPurify.sanitize(`<div class="profile-panel-head"><div><strong>${esc(currentUserDisplayName())}</strong><p class="muted">${esc(currentUserShortRole())}</p></div><span class="profile-panel-badge">${esc(currentUserInitials())}</span></div><div class="profile-panel-language"><label for="profileLanguageSelect">${esc(translateUi('language','Language'))}</label><select id="profileLanguageSelect" class="profile-language-select">${buildLanguageOptionsMarkup(state.uiLanguage||getPreferredUiLanguage())}</select><p class="muted">${esc(translateUi('language_hint','Applies to workspace navigation, profile panels, and primary actions.'))}</p></div><div class="profile-panel-links"><a href="${esc(toAppPath('settings.html'))}" class="profile-panel-link">${esc(translateUi('profile_settings','Profile & Settings'))}</a><a href="${esc(toAppPath('settings.html#supportTicketSection'))}" class="profile-panel-link">${esc(translateUi('support_tickets','Support Tickets'))}</a><a href="${esc(toAppPath('workflows/security-activity.html'))}" class="profile-panel-link">${esc(translateUi('security_activity','Security Activity'))}</a><a href="${esc(toAppPath('help-feedback.html'))}" class="profile-panel-link">${esc(translateUi('help_center','Help Center'))}</a><a href="${esc(toAppPath('help-feedback.html#feedback'))}" class="profile-panel-link">${esc(translateUi('feedback','Feedback'))}</a><button id="profileLogoutBtn" class="profile-panel-link profile-panel-link-button" type="button">${esc(translateUi('logout','Logout'))}</button></div>`);
 if(panel.dataset.bound==='1')return;
 panel.dataset.bound='1';
 toggle.addEventListener('click',(event)=>{event.stopPropagation();openProfilePanel(panel.hidden);});
 document.addEventListener('click',(event)=>{
  if(panel.hidden)return;
  const target=event.target;
  if(!(target instanceof Node))return;
  if(panel.contains(target)||toggle.contains(target))return;
  openProfilePanel(false);
 });
 panel.addEventListener('click',(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  if(target.id==='profileLogoutBtn')performUserLogout();
 });
 panel.addEventListener('change',(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLSelectElement))return;
  if(target.id==='profileLanguageSelect')setPreferredUiLanguage(target.value);
 });
}
function bindWorkspaceTabs(){
 const tabBar=document.querySelector('[data-workspace-tabs]');
 if(!(tabBar instanceof HTMLElement))return;
 if(tabBar.dataset.bound==='1')return;
 tabBar.setAttribute('role','tablist');
 const buttons=Array.from(tabBar.querySelectorAll('[data-workspace-tab-target]')).filter((node)=>node instanceof HTMLButtonElement);
 const panels=Array.from(document.querySelectorAll('[data-workspace-panel]')).filter((node)=>node instanceof HTMLElement);
 if(!buttons.length||!panels.length)return;
 buttons.forEach((button,index)=>{
  const key=String(button.dataset.workspaceTabTarget||`panel-${index+1}`).trim()||`panel-${index+1}`;
  const tabId=button.id||`workspace-tab-${key}`;
  const panel=panels.find((item)=>String(item.dataset.workspacePanel||'')===key);
  button.id=tabId;
  button.setAttribute('role','tab');
  if(panel){
   const panelId=panel.id||`workspace-panel-${key}`;
   panel.id=panelId;
   panel.setAttribute('role','tabpanel');
   panel.setAttribute('aria-labelledby',tabId);
   button.setAttribute('aria-controls',panelId);
  }
 });
 let storedTarget='';
 try{
  storedTarget=String(window.sessionStorage.getItem(workspaceTabStorageKey())||'').trim();
 }catch{}
 const hashTarget=(()=>{
  const raw=String(window.location.hash||'').replace(/^#/,'').trim();
  if(!raw)return '';
  const directButton=buttons.find((button)=>String(button.dataset.workspaceTabTarget||'')===raw);
  if(directButton)return String(directButton.dataset.workspaceTabTarget||'').trim();
  const matchedPanel=panels.find((panel)=>{
   if(String(panel.dataset.workspacePanel||'')===raw)return true;
   if(panel.id===raw)return true;
   return Boolean(panel.querySelector(`[id="${raw}"]`));
  });
  return matchedPanel?String(matchedPanel.dataset.workspacePanel||'').trim():'';
 })();
 const activate=(key)=>{
  const targetKey=String(key||buttons[0]?.dataset.workspaceTabTarget||'').trim();
  buttons.forEach((button)=>{
   const isActive=String(button.dataset.workspaceTabTarget||'')===targetKey;
   button.classList.toggle('active',isActive);
   button.setAttribute('aria-pressed',isActive?'true':'false');
   button.setAttribute('aria-selected',isActive?'true':'false');
   button.tabIndex=isActive?0:-1;
  });
  panels.forEach((panel)=>{
   const isActive=String(panel.dataset.workspacePanel||'')===targetKey;
   panel.hidden=!isActive;
   panel.setAttribute('aria-hidden',isActive?'false':'true');
  });
  try{
   window.sessionStorage.setItem(workspaceTabStorageKey(),targetKey);
  }catch{}
 };
 buttons.forEach((button,index)=>button.addEventListener('keydown',(event)=>{
  if(event.key!=='ArrowRight'&&event.key!=='ArrowLeft'&&event.key!=='Home'&&event.key!=='End')return;
  event.preventDefault();
  const lastIndex=buttons.length-1;
  const nextIndex=
   event.key==='Home'?0:
   event.key==='End'?lastIndex:
   event.key==='ArrowRight'?(index===lastIndex?0:index+1):
   (index===0?lastIndex:index-1);
  const nextButton=buttons[nextIndex];
  if(nextButton){
   nextButton.focus();
   activate(nextButton.dataset.workspaceTabTarget);
  }
 }));
 buttons.forEach((button)=>button.addEventListener('click',()=>activate(button.dataset.workspaceTabTarget)));
 const defaultTarget=buttons.find((button)=>button.classList.contains('active'))?.dataset.workspaceTabTarget||buttons[0]?.dataset.workspaceTabTarget||'';
 const resolvedTarget=
  buttons.some((button)=>String(button.dataset.workspaceTabTarget||'')===hashTarget)?hashTarget:
  buttons.some((button)=>String(button.dataset.workspaceTabTarget||'')===storedTarget)?storedTarget:
  defaultTarget;
 activate(resolvedTarget);
 tabBar.dataset.bound='1';
}
function annotateResponsiveTables(scope=document){
 const root=(scope&&typeof scope.querySelectorAll==='function')?scope:document;
 const tables=root.querySelectorAll('.table-wrap table');
 tables.forEach((table)=>{
  const headers=Array.from(table.querySelectorAll('thead th')).map((th)=>String(th.textContent||'').trim());
  if(!headers.length)return;
  table.querySelectorAll('tbody tr').forEach((row)=>{
   const cells=Array.from(row.children);
   cells.forEach((cell,index)=>{
    if(!(cell instanceof HTMLElement))return;
    if(cell.classList.contains('empty')){cell.removeAttribute('data-label');return;}
    const label=headers[index]||`Column ${index+1}`;
    cell.setAttribute('data-label',label);
   });
  });
 });
}
function setupResponsiveNav(){
 if(document.body.classList.contains('app-shell-active'))return;
 if((page==='home'||page==='policy')&&document.body.classList.contains('landing-page'))return;
 const wrap=document.querySelector('.site-header .nav-wrap');
 if(!(wrap instanceof HTMLElement))return;
 const links=wrap.querySelector('.nav-links');
 if(!(links instanceof HTMLElement))return;
 if(wrap.querySelector('.nav-toggle'))return;
 const toggle=document.createElement('button');
 toggle.type='button';
 toggle.className='nav-toggle';
 toggle.setAttribute('aria-label','Toggle navigation menu');
 toggle.setAttribute('aria-expanded','false');
 toggle.innerHTML=DOMPurify.sanitize('&#9776;');
 const syncState=(open)=>{
  wrap.classList.toggle('nav-open',open);
  toggle.setAttribute('aria-expanded',open?'true':'false');
  toggle.innerHTML=DOMPurify.sanitize(open?'&times;':'&#9776;');
 };
 syncState(false);
 toggle.addEventListener('click',()=>syncState(!wrap.classList.contains('nav-open')));
 links.querySelectorAll('a,button').forEach((node)=>{
  node.addEventListener('click',()=>{if(window.innerWidth<=NAV_COLLAPSE_BREAKPOINT)syncState(false);});
 });
 window.addEventListener('resize',()=>{if(window.innerWidth>NAV_COLLAPSE_BREAKPOINT)syncState(false);});
 wrap.appendChild(toggle);
}
function normalizeInternalHeaderLinks(){
 document.querySelectorAll('.site-header a[href]').forEach((link)=>{
  if(!(link instanceof HTMLAnchorElement))return;
  const href=String(link.getAttribute('href')||'').trim();
  if(!href||href.startsWith('#')||href.startsWith('javascript:')||/^(https?:)?\/\//i.test(href)||href.startsWith('mailto:'))return;
  const basename=pathBasename(href);
  if(!basename)return;
  link.setAttribute('href',toAppPath(basename));
 });
}
function configureProtectedNavigation(){
 if(!SESSION_NAV_PAGES.has(page))return;
 if(!hasActiveSession())return;
 normalizeInternalHeaderLinks();
 const role=currentSessionRole();
 const nav=document.querySelector('.site-header .nav-links');
 const brand=document.querySelector('.site-header .brand');
 if(brand instanceof HTMLAnchorElement){
  brand.setAttribute('href',toAppPath('publisher-dashboard.html'));
  applyWorkspaceBrand(brand);
 }
 if(!(nav instanceof HTMLElement))return;
 nav.innerHTML=DOMPurify.sanitize(workspaceNavigationGroups(role).map((group)=>`<section class="app-nav-group"><p class="app-nav-group-title"><span class="app-nav-group-marker" aria-hidden="true"></span><span>${esc(group.title)}</span></p>${group.items.map((item)=>`<a href="${esc(toAppPath(item.href))}"><span class="nav-link-shell">${buildWorkspaceNavIcon(item.icon)}<span class="nav-link-label">${esc(item.label)}</span></span></a>`).join('')}</section>`).join(''));
}
function choosePreferredLoginError(passwordErr,firebaseErr){
 const passwordMessage=errMsg(passwordErr).toLowerCase();
 const firebaseMessage=errMsg(firebaseErr).toLowerCase();
 const passwordStatus=Number(passwordErr&&passwordErr.status||0);
 const firebaseStatus=Number(firebaseErr&&firebaseErr.status||0);
 if(passwordStatus===429||passwordMessage.includes('too many login attempts'))return passwordErr;
 if(firebaseStatus===429||firebaseMessage.includes('too many attempts'))return firebaseErr;
 if(
  firebaseErr&&
  (firebaseMessage.includes('no firebase account found')||firebaseMessage.includes('email not found'))&&
  (!passwordErr||passwordMessage.includes('invalid email or password')||passwordMessage.includes('user not found')||passwordMessage.includes('login failed'))
 ){
  return new Error('No account found for this email. Use Sign Up to create your workspace first.');
 }
 if(
  firebaseErr&&
  (firebaseMessage.includes('invalid firebase email or password')||firebaseMessage.includes('invalid login credentials'))&&
  passwordErr&&
  (passwordMessage.includes('invalid email or password')||passwordMessage.includes('user not found')||passwordMessage.includes('login failed'))
 ){
  return new Error('Invalid email or password. If this is a Firebase account, use Send Firebase Reset Link.');
 }
 return firebaseErr||passwordErr||new Error('Login failed');
}

const NOTIFICATION_POLL_INTERVAL_MS=45000;
const LIVE_PAGE_REFRESH_INTERVAL_MS=60000;
let notificationPollTimer=null;
let pageAutoRefreshTimer=null;
let pageAutoRefreshInFlight=false;
let notificationFirstLoadComplete=false;
let notificationItems=[];
let notificationKnownIds=new Set();
let deferredNotificationStartRequested=false;
let appVisibilityLifecycleBound=false;
let appShellNavigationBound=false;
let appShellPopstateBound=false;
let appShellNavigationInFlight=null;

function stopPageAutoRefresh(){
 if(pageAutoRefreshTimer){
  window.clearInterval(pageAutoRefreshTimer);
  pageAutoRefreshTimer=null;
 }
 pageAutoRefreshInFlight=false;
}
function startPageAutoRefresh(task,intervalMs=LIVE_PAGE_REFRESH_INTERVAL_MS){
 stopPageAutoRefresh();
 if(typeof task!=='function')return;
 const safeInterval=Math.max(10000,Number(intervalMs)||LIVE_PAGE_REFRESH_INTERVAL_MS);
 pageAutoRefreshTimer=window.setInterval(()=>{
  if(typeof document!=='undefined'&&document.visibilityState==='hidden')return;
  if(pageAutoRefreshInFlight)return;
  pageAutoRefreshInFlight=true;
  Promise.resolve(task()).catch(()=>{}).finally(()=>{pageAutoRefreshInFlight=false;});
 },safeInterval);
}

function notificationLastReadKey(){
 const userId=String(state.user&&state.user.id||'guest').trim()||'guest';
 return `zynclick_notification_last_read_${userId}`;
}
function notificationDismissedKey(){
 const userId=String(state.user&&state.user.id||'guest').trim()||'guest';
 return `zynclick_notification_dismissed_${userId}`;
}
function getDismissedNotificationIds(){
 const raw=parseJSON(localStorage.getItem(notificationDismissedKey())||'[]',[]);
 if(!Array.isArray(raw))return new Set();
 return new Set(raw.map((item)=>String(item||'').trim()).filter(Boolean));
}
function setDismissedNotificationIds(ids){
 const list=Array.from(ids).slice(-400);
 localStorage.setItem(notificationDismissedKey(),JSON.stringify(list));
}
function clearVisibleNotifications(){
 if(!notificationItems.length)return false;
 const dismissed=getDismissedNotificationIds();
 notificationItems.forEach((item)=>{
  const id=String(item&&item.id||'').trim();
  if(id)dismissed.add(id);
 });
 setDismissedNotificationIds(dismissed);
 setNotificationLastReadAt(Date.now());
 return true;
}
async function clearNotificationsOnServer(){
 const payload=extractData(await request('/api/auth/notifications/clear',{method:'POST'}));
 return payload&&typeof payload==='object'?payload:{};
}
function getNotificationLastReadAt(){
 const raw=Number(localStorage.getItem(notificationLastReadKey())||0);
 return Number.isFinite(raw)&&raw>0?raw:0;
}
function setNotificationLastReadAt(value){
 const safe=Math.max(0,Number(value)||Date.now());
 localStorage.setItem(notificationLastReadKey(),String(safe));
}
function notificationRelativeTime(value){
 const date=new Date(value);
 if(Number.isNaN(date.getTime()))return '-';
 const diffMs=Date.now()-date.getTime();
 const diffMin=Math.floor(diffMs/60000);
 if(diffMin<1)return 'just now';
 if(diffMin<60)return `${diffMin}m ago`;
 const diffHour=Math.floor(diffMin/60);
 if(diffHour<24)return `${diffHour}h ago`;
 const diffDay=Math.floor(diffHour/24);
 if(diffDay<7)return `${diffDay}d ago`;
 return date.toLocaleString();
}
function normalizeNotificationSeverity(value){
 const normalized=String(value||'info').toLowerCase();
 if(['success','warning','error','info'].includes(normalized))return normalized;
 return 'info';
}
function normalizeNotificationItem(raw,index){
 const item=raw&&typeof raw==='object'?raw:{};
 const id=String(item.id||`notif-${index}`).trim();
 const createdAt=String(item.created_at||new Date().toISOString());
 const parsed=Date.parse(createdAt);
 return {
  id:id||`notif-${Date.now()}-${index}`,
  title:String(item.title||'Activity update').trim()||'Activity update',
  message:String(item.message||'A new account activity was recorded.').trim()||'A new account activity was recorded.',
  severity:normalizeNotificationSeverity(item.severity),
  created_at:createdAt,
  created_at_ms:Number.isFinite(parsed)?parsed:Date.now(),
 };
}
function shouldSurfaceNotification(item){
 const severity=normalizeNotificationSeverity(item?.severity);
 if(severity==='error'||severity==='warning')return true;
 const text=`${String(item?.title||'')} ${String(item?.message||'')}`.toLowerCase();
 return /(payment|withdraw|deposit|expired|security|verification|approve|approved|reject|rejected|suspend|reactivate|settle|settlement|integrity|failed|campaign|website|review|policy|payout|wallet)/.test(text);
}
function updateNotificationBadge(){
 const badge=document.getElementById('notifCount');
 if(!(badge instanceof HTMLElement))return;
 const lastRead=getNotificationLastReadAt();
 const dismissed=getDismissedNotificationIds();
 const unread=notificationItems.filter((item)=>item.created_at_ms>lastRead&&!dismissed.has(item.id)).length;
 badge.textContent=String(unread);
 badge.style.display=unread>0?'inline-flex':'none';
}
function renderNotificationList(){
 const list=document.getElementById('notifList');
 if(!(list instanceof HTMLElement))return;
 const dismissed=getDismissedNotificationIds();
 const visibleItems=notificationItems.filter((item)=>!dismissed.has(item.id));
 if(!visibleItems.length){
  list.innerHTML=DOMPurify.sanitize('<p class="subtle">No notifications yet.</p>');
  updateNotificationBadge();
  return;
 }
 const lastRead=getNotificationLastReadAt();
 list.innerHTML=visibleItems.map((item)=>{
  const unread=item.created_at_ms>lastRead;
  return `<article class="notif-item ${unread?'unread':''} ${esc(item.severity)}">
   <div class="notif-meta">
    <strong>${esc(item.title)}</strong>
    <time datetime="${esc(item.created_at)}">${esc(notificationRelativeTime(item.created_at))}</time>
   </div>
   <p>${esc(item.message)}</p>
  </article>`;
 }).join('');
 updateNotificationBadge();
}
function showBrowserNotification(item){
 if(typeof Notification==='undefined')return;
 if(Notification.permission!=='granted')return;
 try{new Notification(item.title,{body:item.message});}catch{}
}
async function requestBrowserNotificationPermission(){
 if(typeof Notification==='undefined'){toast('Browser notifications are not supported on this device.');return;}
 if(Notification.permission==='granted'){toast('Browser notifications are already enabled.');return;}
 try{
  const permission=await Notification.requestPermission();
  if(permission==='granted')toast('Browser notifications enabled.');
  else toast('Browser notifications were not enabled.');
 }catch{
  toast('Could not enable browser notifications.');
 }
}
function openNotificationPanel(open){
 const panel=document.getElementById('notifPanel');
 const toggle=document.getElementById('notifToggleBtn');
 if(!(panel instanceof HTMLElement)||!(toggle instanceof HTMLButtonElement))return;
 if(open)openProfilePanel(false);
 panel.hidden=!open;
 toggle.setAttribute('aria-expanded',open?'true':'false');
 if(open){
  setNotificationLastReadAt(Date.now());
  renderNotificationList();
 }
}
function ensureNotificationUI(){
 const host=document.getElementById('appTopbarActions')||document.getElementById('homeNotificationHostDesktop')||document.querySelector('.site-header .nav-links');
 if(!(host instanceof HTMLElement))return;
 let toggle=document.getElementById('notifToggleBtn');
 if(!(toggle instanceof HTMLButtonElement)){
  toggle=document.createElement('button');
  toggle.id='notifToggleBtn';
  toggle.type='button';
  toggle.className='link-btn notif-toggle app-icon-btn';
  toggle.setAttribute('aria-label','Open notifications');
  toggle.setAttribute('aria-expanded','false');
  toggle.innerHTML=DOMPurify.sanitize(`<span class="notif-icon">${buildTopbarBellIcon()}</span><span class="sr-only">Notifications</span><span id="notifCount" class="notif-count" style="display:none">0</span>`);
  host.insertBefore(toggle,host.firstChild);
 }

 let panel=document.getElementById('notifPanel');
 if(!(panel instanceof HTMLElement)){
  panel=document.createElement('section');
  panel.id='notifPanel';
  panel.className='notif-panel';
  panel.hidden=true;
  panel.innerHTML=`<div class="notif-panel-head">
   <h3>Notifications</h3>
   <div class="action-row">
    <button id="notifEnableBtn" type="button" class="btn btn-light">Enable Browser Alerts</button>
    <button id="notifMarkReadBtn" type="button" class="btn btn-light">Mark All Read</button>
    <button id="notifClearBtn" type="button" class="btn btn-light">Clear List</button>
   </div>
  </div>
  <div id="notifList" class="notif-list"><p class="subtle">Loading notifications...</p></div>`;
  document.body.appendChild(panel);
 }
 toggle.setAttribute('aria-label',translateUi('notifications','Notifications'));
 const srLabel=toggle.querySelector('.sr-only');
 if(srLabel instanceof HTMLElement)srLabel.textContent=translateUi('notifications','Notifications');
 const panelTitle=panel.querySelector('.notif-panel-head h3');
 if(panelTitle instanceof HTMLElement)panelTitle.textContent=translateUi('notifications','Notifications');

 if(panel.dataset.bound==='1')return;
 panel.dataset.bound='1';
 toggle.addEventListener('click',(event)=>{event.stopPropagation();openNotificationPanel(panel.hidden);});
 document.addEventListener('click',(event)=>{
  if(panel.hidden)return;
  const target=event.target;
  if(!(target instanceof Node))return;
  if(panel.contains(target)||toggle.contains(target))return;
  openNotificationPanel(false);
 });
 document.getElementById('notifEnableBtn')?.addEventListener('click',()=>{requestBrowserNotificationPermission().catch(()=>{});});
 document.getElementById('notifMarkReadBtn')?.addEventListener('click',()=>{setNotificationLastReadAt(Date.now());renderNotificationList();});
 document.getElementById('notifClearBtn')?.addEventListener('click',async()=>{
  try{
   const payload=await clearNotificationsOnServer();
   notificationItems=[];
   notificationKnownIds=new Set();
   setDismissedNotificationIds(new Set());
   setNotificationLastReadAt(Date.now());
   renderNotificationList();
   const clearedCount=Number(payload&&payload.cleared_count||0);
   toast(clearedCount>0?`Notifications cleaned (${clearedCount}).`:'Notifications cleaned.');
   await refreshNotifications();
  }catch(error){
   if(clearVisibleNotifications()){
    renderNotificationList();
    toast('Notifications cleaned on this device only.');
    return;
   }
   toast(errMsg(error));
  }
 });
}
async function refreshNotifications(){
 if(!hasActiveSession())return;
 if(typeof document!=='undefined'&&document.visibilityState==='hidden')return;
 const payload=extractData(await request('/api/auth/notifications?limit=25'));
 const items=Array.isArray(payload&&payload.items)?payload.items:[];
 const normalized=items.map((item,index)=>normalizeNotificationItem(item,index)).filter((item)=>shouldSurfaceNotification(item));
 const previousIds=new Set(notificationKnownIds);
 notificationKnownIds=new Set(normalized.map((item)=>item.id));
 notificationItems=normalized;
 ensureNotificationUI();
 renderNotificationList();
 if(notificationFirstLoadComplete){
  const newItems=normalized.filter((item)=>!previousIds.has(item.id));
  if(newItems.length){
   const latest=newItems[0];
   toast(`${latest.title}: ${latest.message}`);
   showBrowserNotification(latest);
  }
 }
 notificationFirstLoadComplete=true;
}
function startNotificationCenter(){
 if(!hasActiveSession())return;
 ensureNotificationUI();
 if(typeof document!=='undefined'&&document.visibilityState!=='hidden'){
  refreshNotifications().catch(()=>{});
 }
 if(notificationPollTimer)window.clearInterval(notificationPollTimer);
 notificationPollTimer=window.setInterval(()=>{
  if(typeof document!=='undefined'&&document.visibilityState==='hidden')return;
  refreshNotifications().catch(()=>{});
 },NOTIFICATION_POLL_INTERVAL_MS);
}
function stopNotificationCenter(){
 if(notificationPollTimer){window.clearInterval(notificationPollTimer);notificationPollTimer=null;}
 deferredNotificationStartRequested=false;
 notificationFirstLoadComplete=false;
 notificationItems=[];
 notificationKnownIds=new Set();
 const panel=document.getElementById('notifPanel');
 if(panel)panel.remove();
 const toggle=document.getElementById('notifToggleBtn');
 if(toggle)toggle.remove();
}
function scheduleNotificationCenterStart(){
 if(deferredNotificationStartRequested||!hasActiveSession())return;
 deferredNotificationStartRequested=true;
 const run=()=>{
  deferredNotificationStartRequested=false;
  if(typeof document!=='undefined'&&document.visibilityState==='hidden')return;
  startNotificationCenter();
 };
 const queueRun=()=>{
  if(typeof window.requestIdleCallback==='function'){
   window.requestIdleCallback(()=>run(),{timeout:2200});
   return;
  }
  window.setTimeout(run,900);
 };
 if(typeof document!=='undefined'&&document.readyState!=='complete'){
  const handleLoad=()=>queueRun();
  window.addEventListener('load',handleLoad,{once:true});
  return;
 }
 queueRun();
}
function bindAppVisibilityLifecycle(){
 if(appVisibilityLifecycleBound||typeof document==='undefined')return;
 appVisibilityLifecycleBound=true;
 document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState!=='visible')return;
  if(hasActiveSession()&&!notificationPollTimer){
   scheduleNotificationCenterStart();
  }
 });
}

function bindCommonLayout(){
 ensureProfileMenuUI();
 bindWorkspaceTabs();
 bindAppVisibilityLifecycle();
 scheduleNotificationCenterStart();
 document.getElementById('settingsLogoutBtn')?.addEventListener('click',()=>performUserLogout());
}
function bindSecurityActivity(){
 const items=document.getElementById('securityActivityItems');
 const status=document.getElementById('securityActivityStatus');
 const refresh=document.getElementById('securityActivityRefresh');
 const more=document.getElementById('securityActivityMore');
 if(!items||!status||!refresh||!more)return;
 let cursor=null,busy=false;
 const load=async(reset=false)=>{
  if(busy)return;
  busy=true;refresh.disabled=true;more.disabled=true;
  if(reset){cursor=null;items.replaceChildren();more.hidden=true;}
  status.textContent='Loading security events...';
  try{
   const params=new URLSearchParams({limit:'25'});if(cursor)params.set('cursor',cursor);
   const data=extractData(await request('/api/auth/security-activity?'+params.toString()));
   if(!Array.isArray(data?.items))throw new Error('Invalid security activity response.');
   for(const event of data.items){
    const card=document.createElement('article');card.className='insight-card';
    const title=document.createElement('strong');title.textContent=String(event.label||'Security event');
    const detail=document.createElement('p');detail.textContent=`${formatDate(event.created_at)} · ${event.severity==='warning'?'Review recommended':'Information'}`;
    card.append(title,detail);items.append(card);
   }
   cursor=data.next_cursor||null;more.hidden=!cursor;
   status.textContent=items.childElementCount?`Showing ${items.childElementCount} recorded event(s).`:'No recorded security events found.';
  }catch(error){status.textContent=errMsg(error);more.hidden=!cursor;}
  finally{busy=false;refresh.disabled=false;more.disabled=false;}
 };
 refresh.addEventListener('click',()=>void load(true));
 more.addEventListener('click',()=>void load());
 void load(true);
}

function bindDeliverySchedule(){
 const form=document.getElementById('deliveryScheduleForm');
 const select=document.getElementById('scheduleCampaign');
 const timezone=document.getElementById('scheduleTimezone');
 const windows=document.getElementById('scheduleWindows');
 const add=document.getElementById('scheduleAddWindow');
 const save=document.getElementById('scheduleSave');
 const clear=document.getElementById('scheduleClear');
 const more=document.getElementById('scheduleMoreCampaigns');
 const status=document.getElementById('scheduleStatus');
 const preview=document.getElementById('schedulePreview');
 const previewDays=document.getElementById('schedulePreviewDays');
 const previewPanel=document.getElementById('schedulePreviewPanel');
 const previewSummary=document.getElementById('schedulePreviewSummary');
 const previewWindows=document.getElementById('schedulePreviewWindows');
 if(!form||!select||!timezone||!windows||!add||!save||!clear||!more||!status)return;
 const days=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
 let page=0,busy=false;
 const lock=(value)=>{busy=value;select.disabled=value;more.disabled=value;save.disabled=value||!select.value;clear.disabled=value||!select.value;if(preview)preview.disabled=value;};
 const timeText=(minutes)=>`${String(Math.floor((minutes%1440)/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`;
 const minutes=(value)=>{const [h,m]=value.split(':').map(Number);return h*60+m;};
 const addWindow=(value={day:1,start:540,end:1020})=>{
  if(windows.children.length>=28){status.textContent='A maximum of 28 windows is allowed.';return;}
  const row=document.createElement('fieldset');row.className='action-row';
  const legend=document.createElement('legend');legend.textContent='Delivery window';row.append(legend);
  const day=document.createElement('select');day.dataset.windowDay='';day.setAttribute('aria-label','Weekday');
  days.forEach((name,index)=>{const option=document.createElement('option');option.value=String(index+1);option.textContent=name;day.append(option);});day.value=String(value.day);
  const start=document.createElement('input');start.type='time';start.required=true;start.dataset.windowStart='';start.setAttribute('aria-label','Start time');start.value=timeText(value.start);
  const end=document.createElement('input');end.type='time';end.required=true;end.dataset.windowEnd='';end.setAttribute('aria-label','End time');end.value=timeText(value.end);
  const remove=document.createElement('button');remove.type='button';remove.className='btn btn-light';remove.textContent='Remove';remove.addEventListener('click',()=>{row.remove();if(previewPanel)previewPanel.hidden=true;});
  row.append(day,start,end,remove);windows.append(row);
  if(previewPanel)previewPanel.hidden=true;
 };
 const loadCampaigns=async()=>{
  if(busy)return;lock(true);
  try{
   const data=extractData(await request(`/api/campaigns?page=${page+1}&limit=100`));
   if(!Array.isArray(data?.campaigns))throw new Error('Invalid campaign list.');
   page++;for(const campaign of data.campaigns){const option=document.createElement('option');option.value=campaign.id;option.textContent=campaign.title;select.append(option);}
   more.hidden=page*100>=Number(data.total||0);status.textContent=select.options.length>1?'Select a campaign to edit its schedule.':'No campaigns available.';
  }catch(error){status.textContent=errMsg(error);more.hidden=false;}
  finally{lock(false);}
 };
 select.addEventListener('change',async()=>{
  if(busy)return;windows.replaceChildren();if(!select.value){lock(false);return;}lock(true);
  try{
   const data=extractData(await request(`/api/campaigns/${encodeURIComponent(select.value)}/delivery-schedule`));
   timezone.value=data.schedule?.timezone||Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
   (data.schedule?.windows||[{day:1,start:540,end:1020}]).forEach(addWindow);
   status.textContent=data.invalid?'Stored schedule is invalid. Delivery is blocked until it is repaired.':data.schedule?'Schedule loaded.':'Delivery is currently unrestricted.';
  }catch(error){status.textContent=errMsg(error);select.value='';}
  finally{lock(false);}
 });
 add.addEventListener('click',()=>addWindow());more.addEventListener('click',()=>void loadCampaigns());
 const readSchedule=()=>({timezone:timezone.value.trim(),windows:Array.from(windows.querySelectorAll('fieldset')).map(row=>{
   const start=minutes(row.querySelector('[data-window-start]').value);
   let end=minutes(row.querySelector('[data-window-end]').value);
   if(end===0&&start===0)end=1440;
   return {day:Number(row.querySelector('[data-window-day]').value),start,end};
  })});
 form.addEventListener('input',()=>{if(previewPanel)previewPanel.hidden=true;});
 form.addEventListener('change',()=>{if(previewPanel)previewPanel.hidden=true;});
 preview?.addEventListener('click',async()=>{
  if(busy||!form.reportValidity())return;
  const schedule=readSchedule();if(!schedule.windows.length){status.textContent='Add at least one window.';return;}
  lock(true);try{
   const result=extractData(await request('/api/campaigns/delivery-schedule/preview',{method:'POST',body:{schedule,days:Number(previewDays?.value||7)}}));
   if(!previewPanel||!previewSummary||!previewWindows)return;
   const format=new Intl.DateTimeFormat(undefined,{timeZone:result.timezone,year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'});
   previewWindows.replaceChildren();
   for(const interval of result.windows){const item=document.createElement('li');item.textContent=`${format.format(new Date(interval.start))} – ${format.format(new Date(interval.end))}`;item.title=`${interval.start} – ${interval.end}`;previewWindows.append(item);}
   previewSummary.textContent=`${(result.eligible_minutes/60).toFixed(1)} eligible hours · ${result.timezone} · ${result.windows.length} window(s)`;
   previewPanel.hidden=false;status.textContent='Preview generated for the unsaved schedule.';
  }catch(error){status.textContent=errMsg(error);}finally{lock(false);}
 });
 form.addEventListener('submit',async(event)=>{
  event.preventDefault();if(busy||!select.value)return;
  const schedule=readSchedule();
  if(!schedule.windows.length){status.textContent='Add at least one window.';return;}
  lock(true);try{
   await request(`/api/campaigns/${encodeURIComponent(select.value)}/delivery-schedule`,{method:'PUT',body:schedule});
   status.textContent='Delivery schedule saved.';
  }catch(error){status.textContent=errMsg(error);}finally{lock(false);}
 });
 clear.addEventListener('click',async()=>{
  if(busy||!select.value||!window.confirm('Allow delivery at all times for this campaign?'))return;
  lock(true);try{
   await request(`/api/campaigns/${encodeURIComponent(select.value)}/delivery-schedule`,{method:'DELETE'});
   status.textContent='Delivery is unrestricted.';
  }catch(error){status.textContent=errMsg(error);}finally{lock(false);}
 });
 void loadCampaigns();
}

function bindWorkflowStaticPage(){bindCommonLayout();bindSecurityActivity();bindDeliverySchedule();}
function bindHelpFeedbackPage(){
 bindCommonLayout();
 const form=document.getElementById('workspaceFeedbackForm');
 if(!(form instanceof HTMLFormElement))return;
 const nameInput=form.querySelector('input[name="name"]');
 const emailInput=form.querySelector('input[name="email"]');
 if(nameInput instanceof HTMLInputElement&&!nameInput.value)nameInput.value=String(state.user?.name||'').trim();
 if(emailInput instanceof HTMLInputElement&&!emailInput.value)emailInput.value=String(state.user?.email||'').trim();
 if(form.dataset.bound==='1')return;
 form.dataset.bound='1';
 form.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);
  if(!formEl)return;
  const v=formToObject(formEl);
  const rating=Number(v.rating||0);
  if(!Number.isInteger(rating)||rating<1||rating>5){
   setMessage('workspaceFeedbackMessage','Rating should be between 1 and 5.',true);
   return;
  }
  setMessage('workspaceFeedbackMessage','Submitting feedback...',false);
  try{
   await request('/api/public/feedback',{method:'POST',auth:false,body:{name:String(v.name||'').trim(),email:String(v.email||'').trim(),experience:String(v.experience||'GOOD').trim().toUpperCase(),rating,message:String(v.message||'').trim(),source_page:window.location.href}});
   const keepName=String(v.name||'').trim();
   const keepEmail=String(v.email||'').trim();
   safeFormReset(formEl);
   if(nameInput instanceof HTMLInputElement)nameInput.value=keepName;
   if(emailInput instanceof HTMLInputElement)emailInput.value=keepEmail;
   setMessage('workspaceFeedbackMessage','Thanks. Your feedback has been submitted.',false);
   toast('Feedback submitted successfully.');
  }catch(err){
   setMessage('workspaceFeedbackMessage',errMsg(err),true);
  }
 });
}
function bindLoginPage(){
 const role=currentSessionRole();
 if(hasActiveSession()&&role){
  redirectToRoleDashboard(role);
  return;
 }
 checkApiStatusForAuthPages();
 const form=document.getElementById('loginForm');if(!form)return;
 const firebaseResetBtn=document.getElementById('firebaseResetBtn');
 const firebaseLoginHint=document.getElementById('firebaseLoginHint');
 const primaryLoginBtn=form.querySelector('button[type="submit"]');
 let loginCooldownTimer=null;
 let loginCooldownSeconds=0;
 const readFirebaseEnabled=()=>hasFirebaseLoginConfig();
 const syncFirebaseAuthUi=()=>{
  const enabled=readFirebaseEnabled();
  if(firebaseResetBtn instanceof HTMLButtonElement)firebaseResetBtn.style.display=enabled?'inline-flex':'none';
  if(firebaseLoginHint instanceof HTMLElement){
   firebaseLoginHint.textContent=enabled
    ?'Secure login is active. If 2-step verification is enabled in Settings, enter your 2-step code also.'
    :'Use your registered email and password to sign in.';
  }
  return enabled;
 };

 const setPrimaryLoginButtonState=(label,disabled)=>{
  if(!(primaryLoginBtn instanceof HTMLButtonElement))return;
  primaryLoginBtn.textContent=String(label||'Sign In');
  primaryLoginBtn.disabled=Boolean(disabled);
 };
 const stopLoginCooldown=()=>{
  if(loginCooldownTimer){
   window.clearInterval(loginCooldownTimer);
   loginCooldownTimer=null;
  }
  loginCooldownSeconds=0;
 };
 const isLoginCooldownActive=()=>Boolean(loginCooldownTimer&&loginCooldownSeconds>0);
 const startLoginCooldown=(seconds)=>{
  const safeSeconds=Math.max(5,Math.ceil(Number(seconds)||0));
  stopLoginCooldown();
  loginCooldownSeconds=safeSeconds;
  setPrimaryLoginButtonState(`Retry in ${formatSecondsToClock(loginCooldownSeconds)}`,true);
  setMessage('loginMessage',`Too many attempts. Try again in ${formatSecondsToClock(loginCooldownSeconds)}.`,true);
  loginCooldownTimer=window.setInterval(()=>{
   loginCooldownSeconds=Math.max(0,loginCooldownSeconds-1);
   if(loginCooldownSeconds<=0){
    stopLoginCooldown();
    setPrimaryLoginButtonState('Sign In',false);
    setMessage('loginMessage','You can try signing in again now.',false);
    return;
   }
   setPrimaryLoginButtonState(`Retry in ${formatSecondsToClock(loginCooldownSeconds)}`,true);
  },1000);
 };

 setPrimaryLoginButtonState('Sign In',false);
 syncFirebaseAuthUi();
 const googleBtn=document.getElementById('googleSignInBtn');
 if(googleBtn instanceof HTMLButtonElement&&hasFirebaseLoginConfig()){
  const sdkVersion='13.5.1';
  Promise.all([
   import('https://www.gstatic.com/firebasejs/'+sdkVersion+'/firebase-app.js'),
   import('https://www.gstatic.com/firebasejs/'+sdkVersion+'/firebase-auth.js')
  ]).then(async([appSdk,authSdk])=>{
   const cfg=firebaseConfig();
   const app=appSdk.getApps().find(item=>item.name==='zynclick-google')||
    appSdk.initializeApp({apiKey:cfg.apiKey,authDomain:cfg.authDomain,projectId:cfg.projectId},'zynclick-google');
   const auth=authSdk.getAuth(app);
   await authSdk.setPersistence(auth,authSdk.inMemoryPersistence);
   googleBtn.disabled=false;
   googleBtn.addEventListener('click',async()=>{
    if(googleBtn.disabled)return;
    googleBtn.disabled=true;
    try{
     const result=await authSdk.signInWithPopup(auth,new authSdk.GoogleAuthProvider());
     const idToken=await result.user.getIdToken();
     const values=formToObject(form);
     const data=extractData(await request('/api/auth/firebase-login',{method:'POST',auth:false,
      body:{id_token:idToken,role:'PUBLISHER',allow_account_creation:false,api_key:String(values.api_key||'').trim()||undefined}}));
     saveSession(data.token,data.user);
     await authSdk.signOut(auth).catch(()=>{});
     redirectToRoleDashboard(data.user?.role);
    }catch(error){
     const code=String(error?.code||'');
     const messages={
      'auth/popup-closed-by-user':'Google sign-in was cancelled.',
      'auth/popup-blocked':'Allow pop-ups for this site and try again.',
      'auth/unauthorized-domain':'Google sign-in is not configured for this domain yet.',
      'auth/operation-not-allowed':'Google sign-in is not enabled in Firebase yet.',
      'auth/account-exists-with-different-credential':'Use your existing email sign-in method for this account.'
     };
     setMessage('loginMessage',messages[code]||errMsg(error),true);
    }finally{googleBtn.disabled=false;hidePageLoader(0);}
   });
  }).catch(()=>{setMessage('loginMessage','Google sign-in is temporarily unavailable. Email sign-in remains available.',true);});
 }
 try{
  const params=new URLSearchParams(window.location.search);
  if(params.get('signup')==='success'){
   setMessage('loginMessage','Account created. Login now to access your workspace.',false);
  }
 }catch{}

 form.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);if(!formEl)return;
  const v=formToObject(formEl);
  const email=String(v.email||'').trim();
  const password=String(v.password||'');
  const loginApiKey=String(v.api_key||v.two_step_code||'').trim();
  if(!email||!password){setMessage('loginMessage','Enter email and password first.',true);return;}
  if(isLoginCooldownActive()){
   setMessage('loginMessage',`Too many attempts. Try again in ${formatSecondsToClock(loginCooldownSeconds)}.`,true);
   return;
  }
  setPrimaryLoginButtonState('Signing In...',true);
  try{
   setMessage('loginMessage','Signing in...',false);
   let d;
   const discoveredMethod=await discoverPreferredLoginMethod(email).catch(()=>null);
   if(discoveredMethod==='signup'){
    throw new Error('No account found for this email. Use Sign Up to create your workspace first.');
   }
   let passwordErr=null;
   let firebaseErr=null;
   const firebaseEnabled=syncFirebaseAuthUi();
   if(discoveredMethod==='firebase'){
    if(!firebaseEnabled)throw new Error('Firebase login is not available right now. Refresh and try again.');
    d=await firebaseBridgeLoginWithPassword(email,password,'PUBLISHER',loginApiKey);
   }else if(discoveredMethod==='password'){
    d=extractData(await request('/api/auth/login',{method:'POST',auth:false,body:{email,password,api_key:loginApiKey||undefined}}));
   }else if(firebaseEnabled){
    try{
     d=await firebaseBridgeLoginWithPassword(email,password,'PUBLISHER',loginApiKey);
    }catch(err){
     firebaseErr=err;
    }
   }
   if(!d){
    try{
     d=extractData(await request('/api/auth/login',{method:'POST',auth:false,body:{email,password,api_key:loginApiKey||undefined}}));
    }catch(err){
     passwordErr=err;
    }
   }
   if(!d){
    if(!firebaseEnabled&&!passwordErr)throw new Error('Login service is not available right now.');
    if(firebaseEnabled&&!passwordErr&&firebaseErr)throw firebaseErr;
    throw choosePreferredLoginError(passwordErr,firebaseErr);
   }
   saveSession(d.token,d.user);
   redirectToRoleDashboard(d.user?.role);
 }catch(err){
   const retryAfterSeconds=extractRetryAfterSeconds(err);
   if(Number(err&&err.status)===429||retryAfterSeconds>0){
    startLoginCooldown(retryAfterSeconds);
   }else{
    setMessage('loginMessage',errMsg(err),true);
   }
  }finally{
   hidePageLoader(0);
   if(!isLoginCooldownActive()){
    setPrimaryLoginButtonState('Sign In',false);
   }
  }
 });

 firebaseResetBtn?.addEventListener('click',async()=>{
  const formEl=form instanceof HTMLFormElement?form:null;if(!formEl)return;
  const v=formToObject(formEl);
  const email=String(v.email||'').trim();
  if(!email){setMessage('loginMessage','Enter email first, then click reset.',true);return;}
  if(!syncFirebaseAuthUi()){setMessage('loginMessage','Firebase reset is not available yet. Refresh once and try again.',true);return;}
  setMessage('loginMessage','Sending Firebase reset link...',false);
  if(firebaseResetBtn instanceof HTMLButtonElement)firebaseResetBtn.disabled=true;
  try{
   await firebaseSendPasswordResetEmail(email);
   setMessage('loginMessage','Firebase reset link sent. Check inbox and spam folder.',false);
  }catch(err){
   setMessage('loginMessage',errMsg(err),true);
  }finally{
   hidePageLoader(0);
   if(firebaseResetBtn instanceof HTMLButtonElement)firebaseResetBtn.disabled=false;
  }
 });

 if(firebaseResetBtn instanceof HTMLButtonElement && hasFirebaseLoginConfig()){
  const verifyBtn=document.createElement('button');
  verifyBtn.type='button';
  verifyBtn.className='auth-text-button';
  verifyBtn.textContent='Send Email Verification';
  firebaseResetBtn.insertAdjacentElement('afterend',verifyBtn);
  verifyBtn.addEventListener('click',async()=>{
   const values=formToObject(form);
   const email=String(values.email||'').trim();
   const password=String(values.password||'');
   if(!email||!password){setMessage('loginMessage','Enter your email and password first.',true);return;}
   if(isLoginCooldownActive()){setMessage('loginMessage','Please wait before trying again.',true);return;}
   verifyBtn.disabled=true;
   try{
    setMessage('loginMessage','Sending verification email...',false);
    const session=await firebaseSignInWithPassword(email,password);
    await firebaseSendVerificationEmail(session.idToken);
    setMessage('loginMessage','Verification email sent. Open the link in your inbox, then sign in again.',false);
   }catch(err){setMessage('loginMessage',errMsg(err),true);}
   finally{verifyBtn.disabled=false;hidePageLoader(0);}
  });
 }

}

function bindSignupPage(){
 const role=currentSessionRole();
 if(hasActiveSession()&&role){
  redirectToRoleDashboard(role);
  return;
 }
 checkApiStatusForAuthPages();
 const form=document.getElementById('signupForm');if(!form)return;
 form.addEventListener('submit',async(e)=>{e.preventDefault();const formEl=getFormFromEvent(e);if(!formEl)return;const v=formToObject(formEl);if(!isChecked(v.accept_agreement)){setMessage('signupMessage','Please accept the agreement to continue.',true);return;}if(!hasFirebaseLoginConfig()){
  setMessage('signupMessage','Creating your account...',false);
  try{
   await request('/api/auth/register',{method:'POST',auth:false,body:{name:String(v.name||'').trim(),email:v.email,password:v.password,accept_terms:true,accept_privacy:true,accept_cookie_policy:true}});
   await request('/api/auth/logout',{method:'POST',auth:false});
   safeFormReset(formEl);
   setMessage('signupMessage','Account created successfully. Please login first to enter your workspace.',false);
   window.setTimeout(()=>{navigateReplace('login.html?signup=success');},900);
  }catch(err){setMessage('signupMessage',errMsg(err),true);}
  finally{hidePageLoader(0);}
  return;
 }setMessage('signupMessage','Creating your account...',false);try{const firebaseSession=await ensureFirebaseIdentityForSignup(v.email,v.password);const d=extractData(await request('/api/auth/firebase-login',{method:'POST',auth:false,body:{id_token:firebaseSession.idToken,role:'PUBLISHER',allow_account_creation:true}}));const createdName=String(v.name||'').trim();if(createdName&&d?.token){try{await request('/api/auth/me',{method:'PATCH',auth:false,headers:{Authorization:`Bearer ${d.token}`},body:{name:createdName}});}catch{}}safeFormReset(formEl);setMessage('signupMessage','Account created successfully. Please login first to enter your workspace.',false);window.setTimeout(()=>{navigateReplace('login.html?signup=success');},900);}catch(err){setMessage('signupMessage',errMsg(err),true);}finally{hidePageLoader(0);}});
}

function bindPasswordRecoveryPage(){
 checkApiStatusForAuthPages();
 const form=document.getElementById('forgotApiKeyForm');
 const resultBox=document.getElementById('forgotApiKeyResult');
 if(!(form instanceof HTMLFormElement))return;
 form.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);if(!formEl)return;
  const submitBtn=formEl.querySelector('button[type="submit"]');
  const v=formToObject(formEl);
  const email=String(v.email||'').trim();
  const password=String(v.password||'');
  if(!email||!password){setMessage('forgotApiKeyMessage','Enter email and password first.',true);return;}
  if(submitBtn instanceof HTMLButtonElement)submitBtn.disabled=true;
  if(resultBox instanceof HTMLElement){resultBox.hidden=true;resultBox.innerHTML=DOMPurify.sanitize('');}
  setMessage('forgotApiKeyMessage','Issuing fresh login API key...',false);
  try{
   let data;
   if(hasFirebaseLoginConfig()){
    try{
     const firebaseSession=await firebaseSignInWithPassword(email,password);
     data=extractData(await request('/api/auth/login-api-key/reset-firebase',{method:'POST',auth:false,body:{id_token:firebaseSession.idToken}}))||{};
    }catch(firebaseErr){
     data=extractData(await request('/api/auth/login-api-key/reset',{method:'POST',auth:false,body:{email,password}}))||{};
    }
   }else{
    data=extractData(await request('/api/auth/login-api-key/reset',{method:'POST',auth:false,body:{email,password}}))||{};
   }
   const issuedKey=String(data.login_api_key||'').trim();
   if(resultBox instanceof HTMLElement){
    resultBox.hidden=false;
    resultBox.innerHTML=DOMPurify.sanitize(`<p class="payment-method-title">New Login API Key Issued</p><code class="code-block">${esc(issuedKey||'-')}</code><p class="subtle mt-1">Last 4: ${esc(String(data.login_api_key_last4||'----'))} | Issued: ${esc(formatDate(data.login_api_key_created_at))}</p>`);
   }
   setMessage('forgotApiKeyMessage','Login API key rotated. Save it now, then sign in again.',false);
  }catch(err){
   setMessage('forgotApiKeyMessage',errMsg(err),true);
  }finally{
   if(submitBtn instanceof HTMLButtonElement)submitBtn.disabled=false;
  }
 });
}

function bindSupportContacts(){document.querySelectorAll('[data-support-email]').forEach(el=>{el.textContent=SUPPORT_EMAIL;});document.querySelectorAll('[data-support-alt-email]').forEach(el=>{el.textContent=SUPPORT_ALT_EMAIL;});document.querySelectorAll('[data-support-domain]').forEach(el=>{el.textContent=SUPPORT_DOMAIN;});document.querySelectorAll('[data-support-mailto]').forEach(el=>{if(el instanceof HTMLAnchorElement)el.setAttribute('href',SUPPORT_MAILTO);});document.querySelectorAll('[data-support-alt-mailto]').forEach(el=>{if(el instanceof HTMLAnchorElement)el.setAttribute('href',SUPPORT_ALT_MAILTO);});}
function scheduleNonCriticalUiTask(task,timeout=180){
 if(typeof task!=='function')return;
 const run=()=>{try{task();}catch{}};
 if(typeof window.requestIdleCallback==='function'){
  window.requestIdleCallback(()=>run(),{timeout:Math.max(60,Number(timeout)||180)});
  return;
 }
 window.setTimeout(run,Math.max(0,Number(timeout)||180));
}
function bindMotionElements(){
 if(document.body.classList.contains('app-shell-active'))return;
 const selectors=['.panel','.card','.summary-card','.guide-step','.integration-card','.kpi-card','.insight-card','.step-item','.auth-card','.info-card'];
 const elements=document.querySelectorAll(selectors.join(','));
 const prefersReducedMotion=Boolean(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
 elements.forEach((el,index)=>{
  if(!(el instanceof HTMLElement))return;
  el.classList.add('reveal');
  el.style.setProperty('--reveal-delay',`${Math.min(index*45,650)}ms`);
 });
 if(prefersReducedMotion||typeof IntersectionObserver!=='function'){
  elements.forEach((el)=>{if(el instanceof HTMLElement)el.classList.add('reveal-visible');});
  return;
 }
 const observer=new IntersectionObserver((entries)=>{
  entries.forEach((entry)=>{
   if(!entry.isIntersecting)return;
   if(entry.target instanceof HTMLElement)entry.target.classList.add('reveal-visible');
   observer.unobserve(entry.target);
  });
 },{threshold:0.12,rootMargin:'0px 0px -8% 0px'});
 elements.forEach((el)=>observer.observe(el));
}
function bindHomePage(){
 bindSupportContacts();
 const body=document.body;
 const prefersReducedMotion=Boolean(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
 const header=document.getElementById('landingHeader');
 const scrollProgress=document.getElementById('scrollProgress');
 const navToggle=document.getElementById('homeNavToggle');
 const mobilePanel=document.getElementById('landingMobilePanel');
 const landingLinks=document.getElementById('landingLinks');
 const landingActions=document.getElementById('landingActions');
 const navScrim=document.getElementById('homeNavScrim');
 const homeTopSlot=document.querySelector('.home-top-slot');
 const homeNotificationHostDesktop=document.getElementById('homeNotificationHostDesktop');
 const homeNotificationHostMobile=document.getElementById('homeNotificationHostMobile');
 const homeLanguageSelect=document.getElementById('homeLanguageSelect');
 const homeLanguageSelectMobile=document.getElementById('homeLanguageSelectMobile');
 const homeLanguageLabelDesktop=document.getElementById('homeLanguageLabelDesktop');
 const homeLanguageLabelMobile=document.getElementById('homeLanguageLabelMobile');
 const homeLanguageHintMobile=document.getElementById('homeLanguageHintMobile');
 const counters=Array.from(document.querySelectorAll('[data-counter]'));
 const revealElements=Array.from(document.querySelectorAll('[data-reveal]'));
 const faqItems=Array.from(document.querySelectorAll('.faq-item'));
 const homeNavBreakpoint=980;
 const role=currentSessionRole();
 if(hasActiveSession()&&role){
  const dashboardUrl=toAppPath(dashboardPathForRole(role));
  const loginAction=document.querySelector('.landing-actions .nav-login');
  const ctaAction=document.querySelector('.landing-actions .nav-cta');
  if(loginAction instanceof HTMLAnchorElement){
   loginAction.textContent='Dashboard';
   loginAction.setAttribute('href',dashboardUrl);
  }
  if(ctaAction instanceof HTMLAnchorElement){
   ctaAction.textContent='Open App';
   ctaAction.setAttribute('href',dashboardUrl);
  }
  ensureNotificationUI();
  scheduleNotificationCenterStart();
 }

 document.querySelectorAll('.mockup-chart span[data-h]').forEach((bar)=>{
  const value=Number(bar.getAttribute('data-h'));
  if(!Number.isFinite(value))return;
  bar.style.setProperty('--h',`${Math.max(0,Math.min(100,value))}%`);
 });
 document.querySelectorAll('.demo-bars span[data-w]').forEach((bar)=>{
  const value=Number(bar.getAttribute('data-w'));
  if(!Number.isFinite(value))return;
  bar.style.setProperty('--w',`${Math.max(0,Math.min(100,value))}%`);
 });

 const syncHomeNav=(open)=>{
  if(!navToggle)return;
  const isMobileViewport=window.innerWidth<=homeNavBreakpoint;
  const shouldOpen=Boolean(open&&isMobileViewport);
  body.classList.toggle('home-nav-open',shouldOpen);
  body.style.overflow=shouldOpen?'hidden':'';
  navToggle.setAttribute('aria-expanded',shouldOpen?'true':'false');
  if(mobilePanel instanceof HTMLElement){
   mobilePanel.setAttribute('aria-hidden',shouldOpen?'false':'true');
  }
  if(navScrim instanceof HTMLElement){
   navScrim.setAttribute('aria-hidden',shouldOpen?'false':'true');
  }
  if(shouldOpen){
   const firstAction=mobilePanel?.querySelector('a,button');
   if(firstAction instanceof HTMLElement)window.setTimeout(()=>firstAction.focus(),20);
  }
 };
 const syncHomeNotificationPlacement=()=>{
  const toggle=document.getElementById('notifToggleBtn');
  if(!(toggle instanceof HTMLButtonElement))return;
  const target=window.innerWidth<=homeNavBreakpoint?homeNotificationHostMobile:homeNotificationHostDesktop;
  if(target instanceof HTMLElement&&toggle.parentElement!==target){
   target.appendChild(toggle);
  }
 };
 syncHomeNav(false);
 syncHomeNotificationPlacement();

 const homeLanguageControls=[homeLanguageSelect,homeLanguageSelectMobile].filter((node)=>node instanceof HTMLSelectElement);
 const syncHomeLanguageControls=()=>{
  const activeLanguage=normalizeUiLanguage(state.uiLanguage||getPreferredUiLanguage());
  const labelText=translateUi('language','Language');
  const hintText=translateUi('language_hint','Applies to workspace navigation, profile panels, and primary actions.');
  homeLanguageControls.forEach((select)=>{
   const markup=buildLanguageOptionsMarkup(activeLanguage);
   if(select.innerHTML!==markup)select.innerHTML=DOMPurify.sanitize(markup);
   if(select.value!==activeLanguage)select.value=activeLanguage;
   select.setAttribute('aria-label',labelText);
  });
  if(homeLanguageLabelDesktop)homeLanguageLabelDesktop.textContent=labelText;
  if(homeLanguageLabelMobile)homeLanguageLabelMobile.textContent=labelText;
  if(homeLanguageHintMobile)homeLanguageHintMobile.textContent=hintText;
 };
 syncHomeLanguageControls();
 homeLanguageControls.forEach((select)=>{
  select.addEventListener('change',()=>{
   setPreferredUiLanguage(select.value);
   syncHomeLanguageControls();
  });
 });

 const syncHomeTopSlot=()=>{
  if(!(homeTopSlot instanceof HTMLElement))return;
  const renderedChildren=Array.from(homeTopSlot.children).filter((child)=>{
   if(!(child instanceof HTMLElement))return false;
   if(child.tagName==='SCRIPT')return false;
   return child.offsetHeight>24||child.offsetWidth>24;
  });
  homeTopSlot.classList.toggle('slot-empty',renderedChildren.length===0);
 };
 if(homeTopSlot instanceof HTMLElement){
  const queueHomeTopSlotSync=()=>window.requestAnimationFrame(()=>window.setTimeout(syncHomeTopSlot,80));
  queueHomeTopSlotSync();
  window.addEventListener('load',queueHomeTopSlotSync,{once:true});
  window.setTimeout(syncHomeTopSlot,450);
  window.setTimeout(syncHomeTopSlot,1500);
  if(typeof MutationObserver==='function'){
   const topSlotObserver=new MutationObserver(()=>queueHomeTopSlotSync());
   topSlotObserver.observe(homeTopSlot,{childList:true,subtree:true,attributes:true});
  }
 }

 const updateScrollState=()=>{
  const y=window.scrollY||window.pageYOffset||0;
  if(header)header.classList.toggle('scrolled',y>10);
  if(scrollProgress){
   const max=document.documentElement.scrollHeight-window.innerHeight;
   const width=max>0?Math.min(100,Math.max(0,(y/max)*100)):0;
   scrollProgress.style.width=`${width}%`;
  }
 };
 updateScrollState();
 window.addEventListener('scroll',updateScrollState,{passive:true});

 body.removeAttribute('data-theme');

 navToggle?.addEventListener('click',()=>syncHomeNav(!body.classList.contains('home-nav-open')));
 landingLinks?.querySelectorAll('a').forEach((link)=>link.addEventListener('click',()=>syncHomeNav(false)));
 landingActions?.querySelectorAll('a,button').forEach((link)=>link.addEventListener('click',()=>syncHomeNav(false)));
 navScrim?.addEventListener('click',()=>syncHomeNav(false));
 document.addEventListener('keydown',(event)=>{
  if(event.key==='Escape'&&body.classList.contains('home-nav-open'))syncHomeNav(false);
 });
 document.addEventListener('click',(event)=>{
  if(!body.classList.contains('home-nav-open'))return;
  const target=event.target;
  if(!(target instanceof Node))return;
  const container=header||document.body;
  if(!container.contains(target))syncHomeNav(false);
 });
 window.addEventListener('resize',()=>{if(window.innerWidth>homeNavBreakpoint)syncHomeNav(false);syncHomeNotificationPlacement();});

 if(revealElements.length){
  if(prefersReducedMotion||typeof IntersectionObserver!=='function'){
   revealElements.forEach((el)=>el.classList.add('in-view'));
  }else{
   const revealObserver=new IntersectionObserver((entries)=>{
    entries.forEach((entry)=>{
     if(!entry.isIntersecting)return;
     if(entry.target instanceof HTMLElement)entry.target.classList.add('in-view');
     revealObserver.unobserve(entry.target);
    });
   },{threshold:0.16,rootMargin:'0px 0px -8% 0px'});
   revealElements.forEach((el)=>revealObserver.observe(el));
  }
 }

 const setCounterValue=(el,value)=>{
  const decimals=Math.max(0,Math.min(2,Number(el.dataset.decimals||0)));
  const suffix=String(el.dataset.suffix||'');
  const prefix=String(el.dataset.prefix||'');
  el.textContent=`${prefix}${Number(value).toFixed(decimals)}${suffix}`;
 };
 const runCounter=(el)=>{
  if(el.dataset.counted==='1')return;
  const target=Number(el.dataset.counter||0);
  if(!Number.isFinite(target)){el.dataset.counted='1';return;}
  el.dataset.counted='1';
  if(prefersReducedMotion){setCounterValue(el,target);return;}
  const duration=1500;
  const start=performance.now();
  const animate=(now)=>{
   const progress=Math.min(1,(now-start)/duration);
   const eased=1-Math.pow(1-progress,3);
   setCounterValue(el,target*eased);
   if(progress<1)requestAnimationFrame(animate);
  };
  requestAnimationFrame(animate);
 };
 if(counters.length){
  if(prefersReducedMotion||typeof IntersectionObserver!=='function'){
   counters.forEach((counter)=>runCounter(counter));
  }else{
   const counterObserver=new IntersectionObserver((entries)=>{
    entries.forEach((entry)=>{
     if(!entry.isIntersecting)return;
     if(entry.target instanceof HTMLElement)runCounter(entry.target);
     counterObserver.unobserve(entry.target);
    });
   },{threshold:0.5});
   counters.forEach((counter)=>counterObserver.observe(counter));
  }
 }

 const faqEntries=faqItems.map((item)=>{const trigger=item.querySelector('.faq-trigger');const panel=item.querySelector('.faq-panel');if(!(trigger instanceof HTMLButtonElement)||!(panel instanceof HTMLElement))return null;return {item,trigger,panel};}).filter(Boolean);
 const syncFaqState=(entry,open)=>{
  if(!entry)return;
  const {item,trigger,panel}=entry;
  item.classList.toggle('open',open);
  trigger.setAttribute('aria-expanded',open?'true':'false');
  panel.hidden=false;
  panel.setAttribute('aria-hidden',open?'false':'true');
  panel.style.maxHeight=open?`${panel.scrollHeight}px`:'0px';
 };
 faqEntries.forEach((entry,index)=>{
  syncFaqState(entry,index===0);
  entry.trigger.addEventListener('click',()=>{
   const next=!entry.item.classList.contains('open');
   faqEntries.forEach((other)=>syncFaqState(other,next&&other.item===entry.item));
  });
 });
 if(faqEntries.length){
  window.addEventListener('resize',()=>{
   faqEntries.forEach((entry)=>{
    if(entry.item.classList.contains('open'))entry.panel.style.maxHeight=`${entry.panel.scrollHeight}px`;
   });
  });
 }

 document.querySelectorAll('.ripple-btn').forEach((node)=>{
  if(!(node instanceof HTMLElement))return;
  node.addEventListener('pointerdown',(event)=>{
   const rect=node.getBoundingClientRect();
   const size=Math.max(rect.width,rect.height);
   const ripple=document.createElement('span');
   ripple.className='btn-ripple';
   ripple.style.width=`${size}px`;
   ripple.style.height=`${size}px`;
   ripple.style.left=`${event.clientX-rect.left-size/2}px`;
   ripple.style.top=`${event.clientY-rect.top-size/2}px`;
   node.appendChild(ripple);
   window.setTimeout(()=>ripple.remove(),620);
  });
 });

 const feedbackList=document.getElementById('homeFeedbackList');
 if(feedbackList instanceof HTMLElement){
  const renderFeedback=(items)=>{
   const rows=Array.isArray(items)?items:[];
   if(!rows.length){
    feedbackList.innerHTML=DOMPurify.sanitize('<article class="testimonial-card"><p>No public feedback yet. Be the first to submit your experience.</p><h4>ZynClick Network</h4><small>Waiting for verified submissions</small></article>');
    return;
   }
   feedbackList.innerHTML=rows.map((item)=>{
    const name=esc(String(item?.name||'Verified User'));
    const message=esc(String(item?.message||'').slice(0,420));
    const experience=esc(String(item?.experience||'GOOD').toLowerCase());
    const createdAt=item?.created_at?new Date(item.created_at):null;
    const dateText=createdAt&&!Number.isNaN(createdAt.getTime())?createdAt.toLocaleDateString():'recent';
    const ratingValue=Number(item?.rating);
    const stars=Number.isInteger(ratingValue)?'★'.repeat(Math.max(1,Math.min(5,ratingValue))):'★★★★';
    return `<article class="testimonial-card"><p>"${message}"</p><h4>${name}</h4><small>${stars} · ${experience} · ${esc(dateText)}</small></article>`;
   }).join('');
  };
  scheduleNonCriticalUiTask(async()=>{
   try{
    const payload=extractData(await request('/api/public/feedback?limit=6',{method:'GET',auth:false}));
    renderFeedback(payload?.items||[]);
   }catch{
    renderFeedback([]);
   }
  },120);
 }

 const enableHomeMotion=false;
 if(enableHomeMotion&&window.gsap){
  const gsapLib=window.gsap;
  if(window.ScrollTrigger&&typeof gsapLib.registerPlugin==='function')gsapLib.registerPlugin(window.ScrollTrigger);
  if(!prefersReducedMotion){
   gsapLib.from('.hero-copy > *',{y:26,opacity:0,stagger:0.08,duration:0.72,ease:'power2.out'});
   gsapLib.from('.hero-visual-wrap',{y:32,opacity:0,duration:0.78,delay:0.12,ease:'power2.out'});
   if(window.ScrollTrigger){
    gsapLib.from('#features .feature-card',{opacity:0,y:24,stagger:0.08,duration:0.6,scrollTrigger:{trigger:'#features',start:'top 72%'}});
    gsapLib.from('#product-demo .demo-visual',{opacity:0,x:-42,duration:0.75,scrollTrigger:{trigger:'#product-demo',start:'top 74%'}});
    gsapLib.from('#product-demo .demo-copy',{opacity:0,x:42,duration:0.75,scrollTrigger:{trigger:'#product-demo',start:'top 74%'}});
    gsapLib.to('#product-demo .demo-console',{yPercent:-6,ease:'none',scrollTrigger:{trigger:'#product-demo',start:'top bottom',end:'bottom top',scrub:1}});
   }
  }
 }

 const heroSection=document.querySelector('.hero-section');
 if(heroSection instanceof HTMLElement&&!prefersReducedMotion){
  let frameId=0;
  let currentX=50;
  let currentY=34;
  let currentStrength=0.42;
  let targetX=50;
  let targetY=34;
  let targetStrength=0.42;
  const renderHeroNetwork=()=>{
   currentX+=(targetX-currentX)*0.14;
   currentY+=(targetY-currentY)*0.14;
   currentStrength+=(targetStrength-currentStrength)*0.12;
   heroSection.style.setProperty('--hero-cursor-x',`${currentX.toFixed(2)}%`);
   heroSection.style.setProperty('--hero-cursor-y',`${currentY.toFixed(2)}%`);
   heroSection.style.setProperty('--hero-cursor-strength',currentStrength.toFixed(3));
   if(
    Math.abs(currentX-targetX)>0.08||
    Math.abs(currentY-targetY)>0.08||
    Math.abs(currentStrength-targetStrength)>0.02
   ){
    frameId=requestAnimationFrame(renderHeroNetwork);
   }else{
    frameId=0;
   }
  };
  const queueHeroNetwork=()=>{
   if(frameId)return;
   frameId=requestAnimationFrame(renderHeroNetwork);
  };
  heroSection.addEventListener('pointermove',(event)=>{
   const rect=heroSection.getBoundingClientRect();
   if(!rect.width||!rect.height)return;
   targetX=Math.max(8,Math.min(92,((event.clientX-rect.left)/rect.width)*100));
   targetY=Math.max(10,Math.min(88,((event.clientY-rect.top)/rect.height)*100));
   targetStrength=0.98;
   heroSection.classList.add('hero-interactive');
   queueHeroNetwork();
  });
  heroSection.addEventListener('pointerleave',()=>{
   targetX=50;
   targetY=34;
   targetStrength=0.42;
   heroSection.classList.remove('hero-interactive');
   queueHeroNetwork();
  });
  queueHeroNetwork();
 }

 requestAnimationFrame(()=>body.classList.add('is-loaded'));

 const form=document.getElementById('customerFeedbackForm');
 if(!form)return;
 form.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);
  if(!formEl)return;
  const v=formToObject(formEl);
  const rating=Number(v.rating||0);
  if(!Number.isInteger(rating)||rating<1||rating>5){setMessage('feedbackMessage','Rating should be between 1 and 5.',true);return;}
  setMessage('feedbackMessage','Submitting feedback...',false);
  try{
   await request('/api/public/feedback',{method:'POST',auth:false,body:{name:String(v.name||'').trim(),email:String(v.email||'').trim(),experience:String(v.experience||'GOOD').trim().toUpperCase(),rating,message:String(v.message||'').trim(),source_page:window.location.href}});
   safeFormReset(formEl);
   setMessage('feedbackMessage','Thanks. Your feedback has been submitted.',false);
   toast('Feedback submitted successfully.');
  }catch(err){
   setMessage('feedbackMessage',errMsg(err),true);
  }
 });
}

async function loadProfile(){state.profile=extractData(await request('/api/publishers/me'));}
async function loadWebsites(){state.websites=extractData(await request('/api/publishers/websites'))||[];}
async function loadAdUnits(){state.adUnits=extractData(await request('/api/publishers/ad-units'))||[];}
async function loadCampaigns(){
 const all=[];
 let pageNumber=1;
 let total=0;
 const limit=CAMPAIGN_PAGE_LIMIT;
 while(pageNumber<=CAMPAIGN_MAX_PAGES){
  const data=extractData(await request(`/api/campaigns?page=${pageNumber}&limit=${limit}`))||{};
  const list=Array.isArray(data.campaigns)?data.campaigns:[];
  total=Number(data.total||0);
  all.push(...list);
  if(!list.length||!Number.isFinite(total)||total<=all.length)break;
  pageNumber+=1;
 }
 state.campaigns=all;
 renderCampaignOverviewCards();
}
async function loadEarnings(){const data=extractData(await request('/api/publishers/earnings'))||{};const total=document.getElementById('totalEarnings');const meta=document.getElementById('earningsMeta');const net=Number(data.total_earnings||0);const netEcpm=Number(data.ecpm||0);if(total)total.textContent=net.toFixed(2);if(meta)meta.textContent=`Net eCPM: ${netEcpm.toFixed(2)} | Publisher payout policy: 100% approved earnings after settlement.`;}
function renderProfile(){const n=document.getElementById('publisherName');const e=document.getElementById('publisherEmail');const st=document.getElementById('publisherStatus');const d=document.getElementById('websiteDomain');if(!n||!e||!st||!d)return;n.textContent=state.user?.name||'-';e.textContent=state.user?.email||'-';if(!state.profile){st.textContent='Not Registered';d.textContent='Register your website to continue';return;}const websites=Array.isArray(state.profile.websites)?state.profile.websites:[];const activeWebsites=websites.filter((item)=>!Boolean(item&&item.is_archived));const noActive=Boolean(state.profile.no_active_websites)||(!state.profile.domain&&!state.profile.website_url&&activeWebsites.length===0);if(noActive){st.textContent='Not Registered';d.textContent='Website not exists';return;}st.innerHTML=DOMPurify.sanitize(pill(state.profile.status));d.textContent=`${state.profile.domain||state.profile.website_url||'-'}${state.profile.domain_verified?' (Domain Verified)':''}`;}

function formatAdUnitWindow(unit){const mode=String(unit?.delivery_mode||'IMMEDIATE').toUpperCase();const interval=Number(unit?.refresh_interval_seconds||0);const intervalLabel=interval>0?` | Push Every ${interval}s`:' | Push: Manual/On Load';if(mode!=='SCHEDULED')return `Always Active${intervalLabel}`;const from=unit?.active_from?formatDate(unit.active_from):'Not set';const until=unit?.active_until?formatDate(unit.active_until):'No end';return `${from} -> ${until}${intervalLabel}`;}
function formatCompactDate(value){
 const raw=String(value||'').trim();
 if(!raw)return '-';
 const date=new Date(raw);
 if(Number.isNaN(date.getTime()))return raw;
 return new Intl.DateTimeFormat('en-IN',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(date);
}
function campaignDateRange(c){const start=formatCompactDate(c.start_date);const end=c.end_date?formatCompactDate(c.end_date):'No end date';return `${start} -> ${end}`;}
function campaignPolicyReason(c){
 const review=c&&typeof c==='object'&&c.policy_review&&typeof c.policy_review==='object'?c.policy_review:{};
 const reasons=Array.isArray(review.reasons)?review.reasons.filter(Boolean):[];
 const warnings=Array.isArray(review.warnings)?review.warnings.filter(Boolean):[];
 const summary=String(review.summary||'').trim();
 const firstNote=summary||reasons[0]||warnings[0]||'';
 const status=String(c&&c.status||'').toUpperCase();
 if(status==='REJECTED')return firstNote||'Campaign was rejected by policy checks.';
 if(status==='PENDING')return firstNote||'Campaign is pending admin review.';
 if(status==='COMPLETED')return '';
 return '';
}
function getAdUnitsTableBody(){const explicit=document.getElementById('adUnitsTableBody');if(explicit)return explicit;const hasAdUnitControls=Boolean(document.getElementById('adUnitPlatformFilter')||document.getElementById('adUnitCategoryFilter')||document.getElementById('adUnitStatusFilter')||document.getElementById('loadAdUnitsBtn'));if(!hasAdUnitControls)return null;return document.getElementById('campaignsTableBody');}
function renderAdUnits(){const body=getAdUnitsTableBody();if(!body)return;const platform=String(document.getElementById('adUnitPlatformFilter')?.value||'ALL');const cat=String(document.getElementById('adUnitCategoryFilter')?.value||'ALL');const st=String(document.getElementById('adUnitStatusFilter')?.value||'ALL');const list=state.adUnits.filter(x=>{const unitPlatform=normalizePlatform(x.platform||'WEB');const unitCategory=String(x.category||'GENERAL');const s=x.is_active&&!x.publisher_paused?'ACTIVE':'INACTIVE';if(platform!=='ALL'&&unitPlatform!==platform)return false;if(cat!=='ALL'&&unitCategory!==cat)return false;if(st!=='ALL'&&s!==st)return false;return true;});if(!list.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="12" class="empty">No ad units found.</td></tr>');annotateResponsiveTables();return;}body.innerHTML=DOMPurify.sanitize(list.map(x=>{const code=ensureHttpsSnippet(String(x.code_snippet||'').trim());const codeReady=Boolean(code);const slotLabel=String(x.placement||'default').trim()||'default';const ruleLabel=formatDeliveryRuleName(x);return `<tr><td>${esc(ruleLabel)}<div class="subtle">Live slot: ${esc(slotLabel)} | ${codeReady?'Secure ad code ready':'Ad code pending'}</div></td><td>${esc(normalizePlatform(x.platform||'WEB'))}</td><td>${esc(toCategoryLabel(x.category||'GENERAL'))}</td><td>${esc(x.placement||'-')}</td><td>${esc(x.size)}</td><td>${esc(x.ads_per_page||1)}</td><td>${esc(toCreativePreferenceLabel(x.creative_preference||'BOTH'))}</td><td>${esc(formatAdUnitWindow(x))}</td><td>${pill(x.is_active&&!x.publisher_paused?'ACTIVE':'INACTIVE')}</td><td>${esc(x._count?.impressions||0)}</td><td>${esc(formatDate(x.created_at))}</td><td><button class="btn btn-light" type="button" data-action="copy-snippet" data-id="${esc(x.id)}"${codeReady?'':' disabled'}>${codeReady?'Copy Live Ad Code':'Code Pending'}</button></td></tr>`;}).join(''));annotateResponsiveTables();}
function ensureCampaignInsightsDialog(){
 let dialog=document.getElementById('campaignInsightsDialog');
 if(dialog instanceof HTMLDialogElement)return dialog;
 dialog=document.createElement('dialog');
 dialog.id='campaignInsightsDialog';
 dialog.className='campaign-insights-dialog';
 dialog.setAttribute('aria-labelledby','campaignInsightsTitle');
 dialog.innerHTML=`<div class="campaign-insights-head">
  <h2 id="campaignInsightsTitle">Delivery insights</h2>
  <button type="button" class="btn btn-light" data-close>Close</button></div>
  <label>Observation window <select data-days><option value="7">7 days</option>
  <option value="30" selected>30 days</option><option value="90">90 days</option></select></label>
  <div data-insights role="status" aria-live="polite"></div>
  <details><summary>Campaign forecast planner</summary>
  <form data-forecast class="campaign-forecast-form">
   <label>Budget (INR)<input name="budget" type="number" min="0.01" max="1000000000000" step="0.01" required></label>
   <label>Bid (INR)<input name="bid" type="number" min="0.01" max="1000000000000" step="0.01" required></label>
   <label>Billing model<select name="billingModel"><option>CPM</option><option>CPC</option></select></label>
   <label>Expected CTR (%)<input name="ctrPercent" type="number" min="0" max="100" step="0.01" required></label>
   <label>Days<input name="days" type="number" min="1" max="365" step="1" required></label>
   <label>Daily impression cap (optional)<input name="cap" type="number" min="1" max="2000000000" step="1"></label>
   <button class="btn btn-light" type="submit">Calculate forecast</button>
  </form><div data-forecast-result role="status" aria-live="polite"></div></details>`;
 document.body.appendChild(dialog);
 dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
 dialog.querySelector('[data-days]').addEventListener('change',()=>loadCampaignInsights(dialog));
 dialog.addEventListener('close',()=>{dialog.dataset.campaignId='';});
 dialog.querySelector('[data-forecast]').addEventListener('submit',async(event)=>{
  event.preventDefault();
  const form=event.currentTarget;
  const values=new FormData(form);
  const result=dialog.querySelector('[data-forecast-result]');
  const submit=form.querySelector('button[type="submit"]');
  const body={budget:Number(values.get('budget')),bid:Number(values.get('bid')),
   billingModel:String(values.get('billingModel')),ctrPercent:Number(values.get('ctrPercent')),days:Number(values.get('days'))};
  if(values.get('cap'))body.dailyImpressionCap=Number(values.get('cap'));
  const campaignId=dialog.dataset.campaignId;
  result.textContent='Calculating forecast…';submit.disabled=true;
  try{
   const forecast=extractData(await request('/api/campaigns/forecast',{method:'POST',body}));
   if(dialog.dataset.campaignId!==campaignId)return;
   const count=(n)=>n===null?'Unknown':Number(n).toLocaleString();
   result.textContent=`Estimated impressions: ${count(forecast.estimatedImpressions)} | Clicks: ${count(forecast.estimatedClicks)} | Spend: ${forecast.estimatedSpend===null?'Unknown':inr(forecast.estimatedSpend)} | Limit: ${forecast.limitingFactor.replaceAll('_',' ')}. Uses base CPM bid and supplied CTR. Auction and creative multipliers may change actual charges.`;
  }catch(err){if(dialog.dataset.campaignId===campaignId)result.textContent=errMsg(err);}
  finally{submit.disabled=false;}
 });
 return dialog;
}
async function loadCampaignInsights(dialog){
 const id=dialog.dataset.campaignId;
 if(!id)return;
 const days=dialog.querySelector('[data-days]').value;
 const output=dialog.querySelector('[data-insights]');
 const generation=String((Number(dialog.dataset.generation)||0)+1);
 dialog.dataset.generation=generation;
 output.textContent='Loading delivery insights…';
 try{
  const data=extractData(await request(`/api/campaigns/${encodeURIComponent(id)}/insights?days=${encodeURIComponent(days)}`));
  if(dialog.dataset.campaignId!==id||dialog.dataset.generation!==generation)return;
  const add=(tag,text,parent=output)=>{const el=document.createElement(tag);el.textContent=text;parent.appendChild(el);return el;};
  output.replaceChildren();
  add('h3',data.title);
  add('p',`Status: ${data.status} | Pacing: ${data.pacing.replaceAll('_',' ')} | Budget used: ${data.budgetUsedPercent}%`);
  add('p',`Spent: ${inr(data.spent)} | Remaining: ${inr(data.remainingBudget)} | Expected spend: ${data.expectedSpend===null?'No fixed schedule':inr(data.expectedSpend)}`);
  add('p',`Window impressions: ${Number(data.impressions).toLocaleString()} | Clicks: ${Number(data.clicks).toLocaleString()} | CTR: ${data.ctrPercent}%`);
  add('p',`Average daily spend: ${inr(data.averageDailySpend)} across ${data.projectionBasis.completedUtcDays} completed UTC days. `+
   (data.estimatedExhaustionAt?`Projected budget exhaustion: ${formatCompactDate(data.estimatedExhaustionAt)}.`:'No exhaustion projection available.'));
  if(data.recommendations.length){add('h4','Recommendations');const list=add('ul','');data.recommendations.forEach((text)=>add('li',text,list));}
  const details=add('details','');add('summary','Daily delivery (UTC)',details);
  const table=add('table','',details);const head=add('thead','',table);const header=add('tr','',head);
  ['Date','Impressions','Clicks','CTR'].forEach((text)=>add('th',text,header));
  const body=add('tbody','',table);
  [...data.daily].reverse().forEach((row)=>{const tr=add('tr','',body);
   [row.date,row.impressions,row.clicks,`${row.ctr}%`].forEach((value)=>add('td',String(value),tr));});
 }catch(err){
  if(dialog.dataset.campaignId===id&&dialog.dataset.generation===generation)output.textContent=errMsg(err);
 }
}
const campaignHistoryPanels = new WeakMap();
const campaignDailySpendPanels = new WeakMap();
function campaignDailySpendPanel(dialog) {
 if(campaignDailySpendPanels.has(dialog))return campaignDailySpendPanels.get(dialog);
 const panel=document.createElement('details');
 panel.innerHTML='<summary>Daily spend limit</summary><p>Set a hard INR limit per UTC day. Billed impressions and clicks count toward the limit.</p><form class="form-stack"><label><input name="enabled" type="checkbox"> Enable daily limit</label><label>Daily limit (INR) <input name="limit" type="number" min="0.01" max="1000000000" step="0.01" required></label><button type="submit" class="btn btn-dark" disabled>Save daily limit</button></form><p role="status" aria-live="polite"></p>';
 dialog.appendChild(panel);
 const form=panel.querySelector('form'), save=form.querySelector('button'), status=panel.querySelector('[role="status"]');
 let revision=0,loaded=false;
 const sync=()=>{form.elements.limit.disabled=!form.elements.enabled.checked;};
 form.elements.enabled.addEventListener('change',sync);
 const load=async()=>{
  const id=dialog.dataset.campaignId, version=++revision;
  if(!id)return;
  save.disabled=true;loaded=false;status.textContent='Loading daily spend…';
  try{
   const data=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/daily-spend-limit'));
   if(id!==dialog.dataset.campaignId||version!==revision)return;
   form.elements.enabled.checked=data.limit!==null;form.elements.limit.value=data.limit===null?'':String(data.limit);sync();
   loaded=true;save.disabled=false;
   status.textContent=data.day+' UTC · Spent '+inr(data.spent)+' · Remaining '+(data.remaining===null?'Unlimited':inr(data.remaining));
  }catch(error){if(id===dialog.dataset.campaignId&&version===revision)status.textContent=errMsg(error);}
 };
 panel.addEventListener('toggle',()=>{if(panel.open&&!loaded)void load();});
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  const id=dialog.dataset.campaignId;
  if(!id||!loaded)return;
  save.disabled=true;status.textContent='Saving daily limit…';
  try{
   await request('/api/campaigns/'+encodeURIComponent(id)+'/daily-spend-limit',{method:'PUT',
    body:{limit:form.elements.enabled.checked?Number(form.elements.limit.value):null}});
   if(id===dialog.dataset.campaignId)await load();
  }catch(error){if(id===dialog.dataset.campaignId){status.textContent=errMsg(error);save.disabled=false;}}
 });
 const reset=()=>{revision++;loaded=false;panel.open=false;form.reset();sync();save.disabled=true;status.textContent='';};
 const instance={reset};campaignDailySpendPanels.set(dialog,instance);return instance;
}
const campaignFrequencyPanels = new WeakMap();
function campaignFrequencyPanel(dialog) {
 if(campaignFrequencyPanels.has(dialog))return campaignFrequencyPanels.get(dialog);
 const panel=document.createElement('details');
 panel.innerHTML='<summary>Campaign frequency limit</summary><p>Limits served ads in a fixed window starting with the first permit. Enabled limits require consent, the selected identifier and the shared counter service.</p><form class="form-stack"><label><input name="enabled" type="checkbox"> Enable frequency limit</label><label>Maximum serves <input name="limit" type="number" min="1" max="1000" value="3" required></label><label>Window in seconds <input name="windowSeconds" type="number" min="60" max="2592000" value="86400" required></label><label>Identifier <select name="identity"><option value="VISITOR">Visitor</option><option value="NETWORK">Network user</option></select></label><label>Scope <select name="scope"><option value="CAMPAIGN">Campaign</option><option value="AD_UNIT">Ad unit</option></select></label><button type="submit" class="btn btn-dark" disabled>Save frequency limit</button></form><p role="status" aria-live="polite"></p>';
 dialog.appendChild(panel);
 const form=panel.querySelector('form'), save=form.querySelector('button'), status=panel.querySelector('[role="status"]');
 let revision=0,loaded=false;
 const sync=()=>{for(const name of ['limit','windowSeconds','identity','scope'])form.elements[name].disabled=!form.elements.enabled.checked;};
 form.elements.enabled.addEventListener('change',sync);
 panel.addEventListener('toggle',async()=>{
  if(!panel.open||loaded)return;
  const id=dialog.dataset.campaignId,version=++revision;
  if(!id)return;
  save.disabled=true;status.textContent='Loading frequency limit…';
  try{
   const data=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/frequency-policy'));
   if(id!==dialog.dataset.campaignId||version!==revision)return;
   form.elements.enabled.checked=Boolean(data.policy);
   if(data.policy)for(const name of ['limit','windowSeconds','identity','scope'])form.elements[name].value=String(data.policy[name]);
   sync();loaded=true;save.disabled=false;
   status.textContent=data.invalid?'Stored limit is invalid and delivery is blocked. Save a valid limit to recover.':'Frequency limit loaded.';
  }catch(error){if(id===dialog.dataset.campaignId&&version===revision)status.textContent=errMsg(error);}
 });
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  const id=dialog.dataset.campaignId,version=revision;
  if(!id||!loaded)return;
  const policy=form.elements.enabled.checked?{limit:Number(form.elements.limit.value),
   windowSeconds:Number(form.elements.windowSeconds.value),identity:form.elements.identity.value,scope:form.elements.scope.value}:null;
  save.disabled=true;status.textContent='Saving frequency limit…';
  try{
   await request('/api/campaigns/'+encodeURIComponent(id)+'/frequency-policy',{method:'PUT',body:{policy}});
   if(id===dialog.dataset.campaignId&&version===revision)status.textContent='Frequency limit saved.';
  }catch(error){if(id===dialog.dataset.campaignId&&version===revision)status.textContent=errMsg(error);}
  finally{if(version===revision)save.disabled=!loaded;}
 });
 const reset=()=>{revision++;loaded=false;panel.open=false;form.reset();sync();save.disabled=true;status.textContent='';};
 const instance={reset};campaignFrequencyPanels.set(dialog,instance);return instance;
}
const campaignDomainPanels = new WeakMap();
function campaignDomainPanel(dialog) {
 if(campaignDomainPanels.has(dialog))return campaignDomainPanels.get(dialog);
 const panel=document.createElement('details');
 panel.innerHTML='<summary>Inventory domain targeting</summary><p>Use registered publisher domains. Rules include subdomains and block rules take precedence. An empty allow list permits all unblocked domains.</p><form class="form-stack"><label>Allowed domains, one per line<textarea name="allow" rows="4" maxlength="50000"></textarea></label><label>Blocked domains, one per line<textarea name="block" rows="4" maxlength="50000"></textarea></label><button type="submit" class="btn btn-dark" disabled>Save domain rules</button></form><p role="status" aria-live="polite"></p>';
 dialog.appendChild(panel);
 const form=panel.querySelector('form'), save=form.querySelector('button'), status=panel.querySelector('[role="status"]');
 let revision=0,loaded=false;
 const load=async()=>{
  const id=dialog.dataset.campaignId, version=++revision;
  if(!id)return;
  save.disabled=true;loaded=false;status.textContent='Loading domain rules…';
  try{
   const data=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/inventory-domain-policy'));
   if(id!==dialog.dataset.campaignId||version!==revision)return;
   form.elements.allow.value=data.policy.allow.join('\n');
   form.elements.block.value=data.policy.block.join('\n');
   loaded=true;save.disabled=false;
   status.textContent=data.invalid?'Stored rules are invalid and delivery is blocked. Save valid rules to recover.':'Domain rules loaded.';
  }catch(error){if(id===dialog.dataset.campaignId&&version===revision)status.textContent=errMsg(error);}
 };
 panel.addEventListener('toggle',()=>{if(panel.open&&!loaded)void load();});
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  const id=dialog.dataset.campaignId, version=revision;
  if(!id||!loaded)return;
  const lines=value=>String(value).split(/[\n,]+/).map(x=>x.trim()).filter(Boolean);
  save.disabled=true;status.textContent='Saving domain rules…';
  try{
   const data=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/inventory-domain-policy',{
    method:'PUT',body:{allow:lines(form.elements.allow.value),block:lines(form.elements.block.value)}
   }));
   if(id!==dialog.dataset.campaignId||version!==revision)return;
   form.elements.allow.value=data.policy.allow.join('\n');form.elements.block.value=data.policy.block.join('\n');
   status.textContent='Domain rules saved.';
  }catch(error){if(id===dialog.dataset.campaignId&&version===revision)status.textContent=errMsg(error);}
  finally{if(version===revision)save.disabled=!loaded;}
 });
 const reset=()=>{revision++;loaded=false;panel.open=false;form.reset();save.disabled=true;status.textContent='';};
 const instance={reset};campaignDomainPanels.set(dialog,instance);return instance;
}
const campaignAttributionPanels = new WeakMap();
function campaignAttributionPanel(dialog) {
 if(campaignAttributionPanels.has(dialog))return campaignAttributionPanels.get(dialog);
 const panel=document.createElement('details');
 panel.innerHTML='<summary>Conversion attribution</summary><p>Reports use completed UTC days. Conversion value is recorded on receipt.</p><p data-report role="status" aria-live="polite"></p><button type="button" class="btn btn-light" data-tracking disabled>Loading tracking status</button><p data-tracking-status role="status"></p><button type="button" class="btn btn-light" data-conversions>View recent conversions</button><ul data-conversion-list></ul><button type="button" class="btn btn-light" data-more hidden>Load more</button>';
 dialog.appendChild(panel);
 const report=panel.querySelector('[data-report]'), tracking=panel.querySelector('[data-tracking]');
 const status=panel.querySelector('[data-tracking-status]'), list=panel.querySelector('[data-conversion-list]');
 const recent=panel.querySelector('[data-conversions]'), more=panel.querySelector('[data-more]');
 const daily=document.createElement('details');
 daily.innerHTML='<summary>Daily activity (UTC)</summary><div class="table-wrap"><table><thead><tr><th>Date</th><th>Impressions</th><th>Clicks</th><th>Conversions</th><th>Spend</th><th>Value</th></tr></thead><tbody></tbody></table></div>';
 report.after(daily);
 const dailyBody=daily.querySelector('tbody');
 let revision=0,cursor=null,listing=0,enabled=false;
 const load=async()=>{
  const id=dialog.dataset.campaignId, version=++revision;
  if(!id)return;
  const days=dialog.querySelector('[data-days]').value;
  report.textContent='Loading attribution…';tracking.disabled=true;dailyBody.replaceChildren();
  try{
   const data=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/attribution-report?days='+encodeURIComponent(days)));
   if(id!==dialog.dataset.campaignId||version!==revision)return;
   enabled=Boolean(data.campaign.conversion_tracking_since);
   tracking.textContent=enabled?'Disable conversion tracking':'Enable conversion tracking';tracking.disabled=false;
   const t=data.totals;
   report.textContent='Conversions: '+Number(t.conversions).toLocaleString()+' | Value: '+inr(t.valueMinor/100)+' | Spend: '+inr(t.spend)+' | ROAS: '+(t.roas===null?'Unavailable':t.roas+'x')+' | Cost per conversion: '+(t.costPerConversion===null?'Unavailable':inr(t.costPerConversion));
   for(const row of [...data.daily].reverse()){
    const tr=document.createElement('tr');
    for(const value of [row.date,row.impressions,row.clicks,row.conversions,inr(row.spend),inr(row.valueMinor/100)]){
     const td=document.createElement('td');td.textContent=String(value);tr.appendChild(td);
    }
    dailyBody.appendChild(tr);
   }
  }catch(error){if(id===dialog.dataset.campaignId&&version===revision)report.textContent=errMsg(error);}
 };
 const loadConversions=async(reset)=>{
  const id=dialog.dataset.campaignId, version=++listing;
  if(!id)return;
  if(reset){cursor=null;list.replaceChildren();}
  recent.disabled=true;more.disabled=true;status.textContent='Loading conversions…';
  try{
   const query=cursor?'?cursor='+encodeURIComponent(cursor):'';
   const data=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/conversions'+query));
   if(id!==dialog.dataset.campaignId||version!==listing)return;
   for(const item of data.items){
    const li=document.createElement('li');
    li.textContent=String(item.external_id)+' | '+inr(item.value_minor/100)+' | '+formatCompactDate(item.created_at);
    list.appendChild(li);
   }
   cursor=data.next_cursor;more.hidden=!cursor;status.textContent=list.children.length+' conversions shown.';
  }catch(error){if(id===dialog.dataset.campaignId&&version===listing)status.textContent=errMsg(error);}
  finally{if(version===listing){recent.disabled=false;more.disabled=false;}}
 };
 tracking.addEventListener('click',async()=>{
  const id=dialog.dataset.campaignId;
  if(!id||!window.confirm((enabled?'Disable':'Enable')+' conversion tracking for this campaign?'))return;
  tracking.disabled=true;status.textContent='Updating tracking…';
  try{
   await request('/api/campaigns/'+encodeURIComponent(id)+'/conversion-tracking',{method:'PATCH',body:{enabled:!enabled}});
   if(id===dialog.dataset.campaignId){status.textContent='Tracking updated.';await load();}
  }catch(error){if(id===dialog.dataset.campaignId){status.textContent=errMsg(error);tracking.disabled=false;}}
 });
 recent.addEventListener('click',()=>void loadConversions(true));
 more.addEventListener('click',()=>{if(cursor)void loadConversions(false);});
 panel.addEventListener('toggle',()=>{if(panel.open)void load();});
 dialog.querySelector('[data-days]').addEventListener('change',()=>{if(panel.open)void load();});
 const reset=()=>{
  revision++;listing++;cursor=null;panel.open=false;daily.open=false;dailyBody.replaceChildren();list.replaceChildren();more.hidden=true;
  report.textContent='';status.textContent='';tracking.disabled=true;recent.disabled=false;more.disabled=false;
 };
 const instance={reset};campaignAttributionPanels.set(dialog,instance);return instance;
}
function campaignReviewControl(dialog,campaign) {
 let control=dialog.querySelector('[data-submit-review]');
 if(!control){
  control=document.createElement('div');control.dataset.submitReview='';
  const button=document.createElement('button');button.type='button';button.className='btn btn-light';
  button.textContent='Submit for review';
  const message=document.createElement('p');message.setAttribute('role','status');
  control.append(button,message);dialog.append(control);
  button.addEventListener('click',async()=>{
   const id=dialog.dataset.campaignId;
   if(!id||!window.confirm('Submit this campaign for policy review?'))return;
   button.disabled=true;message.textContent='Submitting…';
   try{
    const result=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/submit-review',{method:'POST'}));
    if(dialog.dataset.campaignId!==id)return;
    message.textContent='Campaign status: '+result.status+'.';
    if(result.status==='REJECTED'&&Array.isArray(result.policy_review?.reasons)){
     message.textContent+=' '+result.policy_review.reasons.join(' ');
    }
    button.hidden=true;
    if(dialog.open)dialog.addEventListener('close',()=>window.location.reload(),{once:true});
    else window.location.reload();
   }catch(error){message.textContent=errMsg(error);}
   finally{button.disabled=false;}
  });
 }
 const allowed=['DRAFT','REJECTED'].includes(campaign.status);
 control.hidden=!allowed;
 control.querySelector('button').hidden=false;
 control.querySelector('[role="status"]').textContent='';
}
function campaignHistoryPanel(dialog) {
 if(campaignHistoryPanels.has(dialog)) return campaignHistoryPanels.get(dialog);
 const panel=document.createElement('details');
 const summary=document.createElement('summary');summary.textContent='Recorded campaign activity';
 const status=document.createElement('p');status.setAttribute('role','status');
 const list=document.createElement('ul');
 const more=document.createElement('button');more.type='button';more.className='btn btn-light';more.textContent='Load more';
 panel.append(summary,status,list,more);dialog.append(panel);
 let cursor=null, loaded=false, busy=false, revision=0;
 const load=async()=>{
  const id=dialog.dataset.campaignId;
  if(!id||busy)return;
  const current=revision;busy=true;more.disabled=true;status.textContent='Loading activity…';
  try{
   const query=new URLSearchParams({limit:'20'});
   if(cursor)query.set('cursor',cursor);
   const data=extractData(await request('/api/campaigns/'+encodeURIComponent(id)+'/history?'+query));
   if(current!==revision||dialog.dataset.campaignId!==id)return;
   for(const entry of data.rows){
    const item=document.createElement('li');
    item.textContent=new Date(entry.created_at).toLocaleString()+' · '+entry.action.replace(/[._]/g,' ')+
      (entry.actor_role?' · '+entry.actor_role:'');
    list.append(item);
   }
   loaded=true;cursor=data.next_cursor;more.hidden=!cursor;more.textContent='Load more';
   status.textContent=list.children.length?'Recorded events through '+formatCompactDate(data.until)+'.':'No recorded activity.';
  }catch(error){
   if(current===revision){status.textContent=errMsg(error);more.hidden=false;more.textContent='Retry';}
  }finally{if(current===revision){busy=false;more.disabled=false;}}
 };
 panel.addEventListener('toggle',()=>{if(panel.open&&!loaded)void load();});
 more.addEventListener('click',()=>void load());
 const reset=()=>{
  revision++;cursor=null;loaded=false;busy=false;panel.open=false;list.replaceChildren();
  status.textContent='';more.hidden=true;more.disabled=false;more.textContent='Load more';
 };
 const instance={reset};campaignHistoryPanels.set(dialog,instance);reset();return instance;
}
async function openCampaignInsights(id,trigger){
 const campaign=state.campaigns.find((item)=>String(item.id)===String(id));
 if(!campaign){toast('Campaign not found. Refresh and retry.');return;}
 const dialog=ensureCampaignInsightsDialog();
 dialog.dataset.campaignId=id;
 campaignReviewControl(dialog,campaign);
 campaignHistoryPanel(dialog).reset();
 campaignDailySpendPanel(dialog).reset();
 campaignFrequencyPanel(dialog).reset();
 campaignDomainPanel(dialog).reset();
 campaignAttributionPanel(dialog).reset();
 dialog.querySelector('[data-days]').value='30';
 const form=dialog.querySelector('[data-forecast]');
 form.elements.budget.value=String(Math.max(0,Number(campaign.budget||0)-Number(campaign.spent||0)).toFixed(2));
 form.elements.bid.value=String(campaign.bid_amount||'');
 form.elements.billingModel.value=campaign.billing_model||'CPM';
 form.elements.ctrPercent.value=String(campaign.expected_ctr??1);
 form.elements.days.value='30';form.elements.cap.value=String(campaign.daily_impression_cap||'');
 dialog.querySelector('[data-forecast-result]').textContent='';
 dialog.querySelector('details').open=false;
 if(!dialog.open)dialog.showModal();
 dialog.addEventListener('close',()=>{if(trigger.isConnected)trigger.focus();},{once:true});
 await loadCampaignInsights(dialog);
}
function mountAdminAuditSearch(){
 if(!location.pathname.endsWith('/admin-dashboard.html'))return;
 const main=document.querySelector('main');
 if(!main)return;
 const panel=document.createElement('section');
 panel.className='panel';
 panel.innerHTML='<details><summary>Audit log search</summary><form class="form-stack"><label>Action <input name="action" maxlength="120"></label><label>Entity type <input name="entityType" maxlength="80"></label><label>Actor ID <input name="actorId" maxlength="128"></label><label>From <input name="from" type="datetime-local"></label><label>To <input name="to" type="datetime-local"></label><button class="btn btn-dark" type="submit">Search audit log</button></form><p role="status" aria-live="polite"></p><div class="table-wrap"><table><thead><tr><th>Time</th><th>Action</th><th>Actor</th><th>Entity</th></tr></thead><tbody></tbody></table></div><button class="btn btn-light" type="button" data-next hidden>Load more</button></details>';
 main.appendChild(panel);
 const form=panel.querySelector('form'), body=panel.querySelector('tbody'), status=panel.querySelector('[role="status"]'), next=panel.querySelector('[data-next]');
 let cursor=null, filters=new URLSearchParams(), busy=false;
 const load=async(reset)=>{
  if(busy)return;
  if(reset){
   filters=new URLSearchParams();
   for(const [key,value] of new FormData(form)){
    if(!String(value).trim())continue;
    filters.set(key,['from','to'].includes(key)?new Date(String(value)).toISOString():String(value).trim());
   }
   cursor=null;body.replaceChildren();
  }
  const params=new URLSearchParams(filters);
  if(cursor)params.set('cursor',cursor);
  busy=true;next.disabled=true;status.textContent='Loading audit entries…';
  try{
   const data=extractData(await request('/api/admin/audit-logs?'+params.toString()));
   if(!Array.isArray(data?.rows))throw new Error('Invalid audit response.');
   for(const entry of data.rows){
    const row=document.createElement('tr');
    for(const value of [entry.created_at,entry.action,entry.actor_user_id||entry.actor_role||'System',[entry.entity_type,entry.entity_id].filter(Boolean).join(' / ')||'—']){
     const cell=document.createElement('td');cell.textContent=String(value);row.appendChild(cell);
    }
    body.appendChild(row);
   }
   cursor=data.next_cursor;next.hidden=!cursor;
   status.textContent=`${body.children.length} entries shown. Search through ${data.until}.`;
  }catch(error){status.textContent=errMsg(error);}
  finally{busy=false;next.disabled=false;}
 };
 form.addEventListener('submit',event=>{event.preventDefault();void load(true);});
 next.addEventListener('click',()=>{if(cursor)void load(false);});
}
mountAdminAuditSearch();
function mountTrafficQualityReview(){
 if(!location.pathname.endsWith('/admin-dashboard.html'))return;
 const main=document.querySelector('main');if(!main)return;
 const panel=document.createElement('section');panel.className='panel';
 panel.innerHTML='<details><summary>Traffic quality review</summary><p>Review repeated clicks and high click-through rates. Shared networks and measurement differences can produce these signals.</p><form class="form-stack"><label>Window <select name="days"><option value="1">24 hours</option><option value="3">3 days</option><option value="7">7 days</option></select></label><label>Campaign ID (optional) <input name="campaign" maxlength="128" pattern="[A-Za-z0-9_-]{8,128}"></label><label>Maximum rows <input name="limit" type="number" min="1" max="100" value="50" required></label><button class="btn btn-dark" type="submit">Run review</button><button class="btn btn-light" type="button" data-export disabled>Download CSV</button></form><p role="status" aria-live="polite"></p><div class="table-wrap"><table><thead><tr><th>Campaign</th><th>Impressions</th><th>Clicks</th><th>CTR</th><th>Repeated sources</th><th>Excess clicks</th><th>Signals</th></tr></thead><tbody></tbody></table></div></details>';
 main.appendChild(panel);
 const actionHeading=document.createElement('th');actionHeading.textContent='Review';
 panel.querySelector('thead tr')?.append(actionHeading);
 const form=panel.querySelector('form'), submit=form.querySelector('[type="submit"]'), download=form.querySelector('[data-export]');
 const status=panel.querySelector('[role="status"]'), body=panel.querySelector('tbody');
 let filters=null,busy=false;
 const controls=()=>{submit.disabled=busy;download.disabled=busy||!filters;};
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(busy)return;
  const values=new FormData(form), params=new URLSearchParams({days:String(values.get('days')),limit:String(values.get('limit'))});
  const campaign=String(values.get('campaign')||'').trim();if(campaign)params.set('campaignId',campaign);
  busy=true;filters=null;controls();body.replaceChildren();status.textContent='Reviewing traffic…';
  try{
   const data=extractData(await request('/api/admin/traffic-quality?'+params));
   for(const row of data.rows){
    const tr=document.createElement('tr');
    for(const value of [row.title+' ('+row.campaignId+')',row.impressions,row.clicks,row.ctrPercent==null?'—':row.ctrPercent+'%',row.repeatedSources,row.excessClicks,row.signals.join(', ')]){
     const td=document.createElement('td');td.textContent=String(value);tr.appendChild(td);
    }
    const actionCell=document.createElement('td'), review=document.createElement('button');
    review.type='button';review.className='btn btn-light';review.textContent='Review case';
    review.addEventListener('click',()=>window.openTrafficReviewForCampaign?.(row.campaignId,Number(values.get('days')),review));
    actionCell.append(review);tr.append(actionCell);
    body.appendChild(tr);
   }
   filters=params;status.textContent=data.rows.length+' of '+data.totalFlagged+' flagged campaigns. Window '+data.period.start+' to '+data.period.endExclusive+'. Repeated source threshold '+data.thresholds.repeatedClicksPerSource+' clicks.';
  }catch(error){status.textContent=errMsg(error);}
  finally{busy=false;controls();}
 });
 download.addEventListener('click',async()=>{
  if(busy||!filters)return;
  busy=true;controls();status.textContent='Preparing current CSV…';
  try{
   const params=new URLSearchParams(filters);params.set('format','csv');
   const csv=await request('/api/admin/traffic-quality?'+params);
   if(typeof csv!=='string')throw new Error('Invalid CSV response.');
   const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
   const link=document.createElement('a');link.href=url;link.download='traffic-quality.csv';link.click();
   setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent='CSV downloaded using the selected filters.';
  }catch(error){status.textContent=errMsg(error);}
  finally{busy=false;controls();}
 });
}
mountTrafficQualityReview();
function mountModelEvaluation(){
 if(!location.pathname.endsWith('/admin-dashboard.html'))return;
 const main=document.querySelector('main');
 if(!main)return;
 const panel=document.createElement('section');
 panel.className='panel';
 panel.innerHTML='<details><summary>Offline model evaluation</summary><p>Upload a held-out JSON dataset with label, probability and optional baseline for each row.</p><form class="form-stack"><label>Dataset <input type="file" name="dataset" accept=".json,application/json" required></label><button class="btn btn-dark" type="submit">Evaluate dataset</button></form><p role="status" aria-live="polite"></p><pre></pre></details>';
 main.appendChild(panel);
 const form=panel.querySelector('form'), status=panel.querySelector('[role="status"]'), result=panel.querySelector('pre');
 form.addEventListener('submit',async event=>{
  event.preventDefault();
  const file=form.elements.dataset.files?.[0];
  if(!file)return;
  if(file.size>2*1024*1024){status.textContent='Dataset must be at most 2 MB.';return;}
  const button=form.querySelector('button');
  button.disabled=true;result.textContent='';status.textContent='Evaluating…';
  try{
   const parsed=JSON.parse(await file.text());
   const payload=Array.isArray(parsed)?{rows:parsed}:parsed;
   const response=extractData(await request('/api/admin/ai/evaluate',{method:'POST',body:payload}));
   if(!response?.candidate)throw new Error('Invalid evaluation response.');
   const m=response.candidate;
   const format=value=>value==null?'N/A':Number(value).toFixed(4);
   status.textContent=`Samples ${m.samples} · AUC ${format(m.roc_auc)} · Brier ${format(m.brier)} · Log loss ${format(m.log_loss)} · ECE ${format(m.expected_calibration_error)}`;
   if(response.paired_comparison)status.textContent+=` · ${String(response.paired_comparison.decision).replace(/_/g,' ')}: ${response.paired_comparison.reason}`;
   if(Array.isArray(response.segments)&&response.segments.length)status.textContent+=` · ${response.segments.length} segment(s) evaluated`;
   result.textContent=JSON.stringify(response,null,2);
  }catch(error){status.textContent=errMsg(error);}
  finally{button.disabled=false;}
 });
}
mountModelEvaluation();
function mountAccountExport(){
 const button=document.getElementById('accountExportBtn');
 if(!(button instanceof HTMLButtonElement))return;
 const cancel=document.getElementById('accountExportCancel');
 const status=document.getElementById('accountExportStatus');
 const section=document.getElementById('accountExportSection');
 let cancelled=false;
 button.addEventListener('click',async()=>{
  const names=['profile','campaigns','websites','ad_units','transactions','payment_methods','support_tickets','support_messages','conversions','conversion_keys','webhook_endpoints','webhook_deliveries','support_article_feedback','activity'];
  const chosen=section.value==='all'?names:[section.value];
  const data={exported_at:new Date().toISOString(),sections:{}};
  cancelled=false;button.disabled=true;cancel.hidden=false;section.disabled=true;
  let count=0;
  try{
   for(const name of chosen){
    const rows=[];let cursor=null;const seen=new Set();
    do{
     if(cancelled)throw new Error('Export cancelled.');
     const params=new URLSearchParams({limit:'100'});
     if(cursor)params.set('after',cursor);
     const page=extractData(await request('/api/auth/data-export/'+name+'?'+params.toString()));
     if(!Array.isArray(page?.rows))throw new Error('Invalid export response.');
     rows.push(...page.rows);count+=page.rows.length;
     if(count>50000)throw new Error('Export exceeds 50,000 records. Select individual sections.');
     status.textContent=`Preparing ${name.replaceAll('_',' ')} · ${count.toLocaleString()} records`;
     cursor=page.next_cursor;
     if(cursor&&seen.has(cursor))throw new Error('Export pagination stopped advancing.');
     if(cursor)seen.add(cursor);
    }while(cursor);
    data.sections[name]=rows;
   }
   if(cancelled)throw new Error('Export cancelled.');
   const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
   const link=document.createElement('a');link.href=url;link.download='zynclick-account-data.json';
   document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
   status.textContent=`Downloaded ${count.toLocaleString()} records.`;
  }catch(error){status.textContent=errMsg(error);}
  finally{button.disabled=false;cancel.hidden=true;section.disabled=false;}
 });
 cancel.addEventListener('click',()=>{cancelled=true;status.textContent='Cancelling after the current request…';});
}
mountAccountExport();
function mountPublisherUnitControls(){
 const body=getAdUnitsTableBody();
 if(!body)return;
 const decorate=()=>{
  for(const row of body.querySelectorAll('tr')){
   const copy=row.querySelector('[data-action="copy-snippet"]');
   if(!copy||row.querySelector('[data-unit-delivery]'))continue;
   const unit=state.adUnits.find(item=>item.id===copy.dataset.id);
   if(!unit||unit.is_archived||!unit.is_active)continue;
   if(unit.publisher_paused&&row.children[8])row.children[8].textContent='PAUSED';
   const button=document.createElement('button');
   button.type='button';button.className='btn btn-light';
   button.dataset.unitDelivery=unit.id;
   button.textContent=unit.publisher_paused?'Resume delivery':'Pause delivery';
   copy.parentElement.appendChild(button);
  }
 };
 new MutationObserver(decorate).observe(body,{childList:true});
 decorate();
 body.addEventListener('click',async event=>{
  const button=event.target instanceof Element?event.target.closest('[data-unit-delivery]'):null;
  if(!(button instanceof HTMLButtonElement))return;
  const unit=state.adUnits.find(item=>item.id===button.dataset.unitDelivery);
  if(!unit)return;
  button.disabled=true;
  try{
   await request('/api/publishers/ad-units/'+encodeURIComponent(unit.id)+'/delivery',
    {method:'PATCH',body:{active:Boolean(unit.publisher_paused)}});
   await loadAdUnits();renderAdUnits();
   toast(unit.publisher_paused?'Delivery resumed.':'Delivery paused.');
  }catch(error){toast(errMsg(error));}
  finally{button.disabled=false;}
 });
}
mountPublisherUnitControls();
const selectedCampaignIds=new Set();
function updateCampaignBulkStatus(message){
 const status=document.getElementById('campaignBulkStatus');
 if(status)status.textContent=message||`${selectedCampaignIds.size} selected.`;
}
function decorateCampaignSelection(){
 document.querySelectorAll('#campaignsTableBody tr').forEach(row=>{
  const id=row.querySelector('[data-action="campaign-insights"]')?.dataset.id;
  const cell=row.querySelector('td');
  if(!id||!cell)return;
  const label=document.createElement('label');
  const checkbox=document.createElement('input');
  checkbox.type='checkbox';checkbox.dataset.campaignSelect=id;
  checkbox.checked=selectedCampaignIds.has(id);
  label.append(checkbox,document.createTextNode(' Select campaign'));
  cell.prepend(label);
 });
}
document.addEventListener('change',event=>{
 const input=event.target;
 if(!(input instanceof HTMLInputElement)||!input.dataset.campaignSelect)return;
 const id=input.dataset.campaignSelect;
 if(input.checked&&selectedCampaignIds.size>=25){input.checked=false;updateCampaignBulkStatus('Select at most 25 campaigns.');return;}
 if(input.checked)selectedCampaignIds.add(id);else selectedCampaignIds.delete(id);
 updateCampaignBulkStatus();
});
document.addEventListener('click',async event=>{
 const button=event.target instanceof Element?event.target.closest('[data-bulk-command]'):null;
 if(!(button instanceof HTMLButtonElement))return;
 const command=button.dataset.bulkCommand;
 const boxes=[...document.querySelectorAll('#campaignsTableBody input[data-campaign-select]')];
 if(command==='select'){
  for(const box of boxes){if(selectedCampaignIds.size>=25&&!selectedCampaignIds.has(box.dataset.campaignSelect))break;
   selectedCampaignIds.add(box.dataset.campaignSelect);box.checked=true;}
  updateCampaignBulkStatus(`${selectedCampaignIds.size} selected (maximum 25).`);return;
 }
 if(command==='clear'){selectedCampaignIds.clear();boxes.forEach(box=>{box.checked=false;});updateCampaignBulkStatus();return;}
 if(!['PAUSED','ACTIVE'].includes(command)||!selectedCampaignIds.size)return;
 if(!confirm(`${command==='PAUSED'?'Pause':'Resume'} ${selectedCampaignIds.size} selected campaigns?`))return;
 const controls=[...document.querySelectorAll('#campaignBulkControls button')];
 controls.forEach(control=>{control.disabled=true;});
 try{
  const data=extractData(await request('/api/campaigns/bulk-status',{method:'POST',body:{ids:[...selectedCampaignIds],status:command}}));
  if(!Array.isArray(data?.results))throw new Error('Invalid bulk status response.');
  for(const result of data.results)if(result.success)selectedCampaignIds.delete(result.id);
  await loadCampaigns();renderCampaigns();
  const failures=data.results.filter(result=>!result.success);
  updateCampaignBulkStatus(`${data.succeeded} updated. ${failures.length} failed. ${failures.map(result=>result.message||result.id).join(' ')}`);
 }catch(error){updateCampaignBulkStatus(errMsg(error));}
 finally{controls.forEach(control=>{control.disabled=false;});}
});
/** Display the same pacing inputs used by the live auction. */
function showCampaignPacing(snapshot){
 const dialog=document.createElement('dialog');
 dialog.className='campaign-pacing-dialog';
 dialog.setAttribute('aria-labelledby','campaignPacingTitle');
 const heading=document.createElement('h2');
 heading.id='campaignPacingTitle';
 heading.textContent='Campaign pacing';
 const intro=document.createElement('p');
 intro.textContent='Live auction pacing snapshot. Linear schedule comparisons are informational.';
 const list=document.createElement('dl');
 const percent=(v)=>v==null?'Unavailable':String((Number(v)*100).toFixed(1))+'%';
 const rows=[
  ['Status',String(snapshot.status||'Unknown')],
  ['Budget remaining',inr(Number(snapshot.remaining_budget||0))],
  ['Budget spent',percent(snapshot.spent_ratio)],
  ['Schedule elapsed',percent(snapshot.lifecycle_progress)],
  ['Pace difference',snapshot.pace_gap==null?'Unavailable':String((Number(snapshot.pace_gap)*100).toFixed(1))+' percentage points'],
  ['Auction pacing multiplier',String(Number(snapshot.auction_pacing_multiplier||0).toFixed(3))+'×'],
  ['As of',new Date(String(snapshot.as_of||'')).toLocaleString()],
 ];
 for(const [label,value] of rows){
  const term=document.createElement('dt'); term.textContent=label;
  const detail=document.createElement('dd'); detail.textContent=value;
  list.append(term,detail);
 }
 const descriptions={
  DELIVERY_INACTIVE:'Delivery is inactive.',
  BEFORE_START:'The campaign start time has not arrived.',
  AFTER_END:'The campaign end time has passed.',
  BUDGET_EXHAUSTED:'The available budget is exhausted.',
  LOW_REMAINING_BUDGET:'Less than 8% of the budget remains.',
  AHEAD_OF_LINEAR_PACE:'Spend is ahead of the linear schedule.',
  BEHIND_LINEAR_PACE:'Spend is behind the linear schedule.',
 };
 const signals=document.createElement('ul');
 for(const signal of Array.isArray(snapshot.signals)?snapshot.signals:[]){
  const item=document.createElement('li');
  item.textContent=descriptions[signal]||String(signal);
  signals.append(item);
 }
 if(!signals.children.length){
  const item=document.createElement('li'); item.textContent='No pacing signals at this time.'; signals.append(item);
 }
 const close=document.createElement('button');
 close.type='button'; close.className='btn btn-light'; close.textContent='Close';
 close.addEventListener('click',()=>dialog.close());
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 dialog.append(heading,intro,list,signals,close);
 document.body.append(dialog);
 dialog.showModal();
}

function renderCampaigns(){
 const body=document.getElementById('campaignsTableBody');
 const statusFilter=String(document.getElementById('campaignStatusFilter')?.value||'LIVE').toUpperCase();
 const searchQuery=String(document.getElementById('campaignSearchInput')?.value||'').trim().toLowerCase();
 const meta=document.getElementById('campaignListMeta');
 if(!body)return;
 const list=Array.isArray(state.campaigns)?state.campaigns:[];
 renderCampaignOverviewCards();
 if(!list.length){
  if(meta)meta.textContent='No campaigns listed yet. Create your first campaign to start delivery.';
  body.innerHTML=DOMPurify.sanitize('<tr><td colspan="10" class="empty">No campaigns created yet.</td></tr>');
  annotateResponsiveTables();
  return;
 }
 const statusPriority={ACTIVE:0,PENDING:1,PAUSED:2,DRAFT:3,COMPLETED:4,REJECTED:5};
 const matchStatus=(status)=>{
  if(statusFilter==='ALL')return true;
  if(statusFilter==='LIVE')return ['ACTIVE','PENDING','PAUSED'].includes(status);
  return status===statusFilter;
 };
 const filtered=[...list]
  .filter((campaign)=>{
   const status=String(campaign?.status||'').toUpperCase();
   if(!matchStatus(status))return false;
   if(!searchQuery)return true;
   const payload=asObjectRecord(campaign?.creative_payload);
   const enabledFormats=Array.isArray(payload.enabled_formats)?payload.enabled_formats.join(' '):'';
   const blob=[campaign?.title,campaign?.status,campaign?.platform,campaign?.category,campaign?.billing_model,campaign?.ad_size,payload.ad_format,payload.primary_format,payload.layout,enabledFormats].map((value)=>String(value||'').toLowerCase()).join(' ');
   return blob.includes(searchQuery);
  })
  .sort((a,b)=>{
   const aStatus=String(a?.status||'').toUpperCase();
   const bStatus=String(b?.status||'').toUpperCase();
   const aRank=Number.isFinite(statusPriority[aStatus])?statusPriority[aStatus]:9;
   const bRank=Number.isFinite(statusPriority[bStatus])?statusPriority[bStatus]:9;
   if(aRank!==bRank)return aRank-bRank;
   const aTime=new Date(String(a?.created_at||0)).getTime();
   const bTime=new Date(String(b?.created_at||0)).getTime();
   return bTime-aTime;
 });
 if(meta){
  meta.textContent=`Showing ${filtered.length} of ${list.length} campaigns | Filter: ${statusFilter==='LIVE'?'Live priority':statusFilter}.`;
 }
 if(!filtered.length){
  body.innerHTML=DOMPurify.sanitize('<tr><td colspan="10" class="empty">No campaigns match current filter.</td></tr>');
  annotateResponsiveTables();
  return;
 }
 body.innerHTML=filtered.map((c)=>{
  const note=campaignPolicyReason(c);
  const creativeMeta=customAdExperienceMeta({platform:c?.platform,display_preferences:asObjectRecord(c?.creative_payload)});
  const status=String(c.status||'').toUpperCase();
  const budget=Math.max(0,Number(c.budget||0));
  const spent=Math.max(0,Number(c.spent||0));
  const remaining=Math.max(0,Number((budget-spent).toFixed(2)));
  const impressions=Math.max(0,Number(c._count?.impressions||0));
  const variantPreviewBtn=['ACTIVE','PENDING','PAUSED','DRAFT'].includes(status)?`<button class="btn btn-light" type="button" data-action="preview-campaign-variants" data-id="${esc(c.id)}">Variant Lab</button>`:'';
  const variantLaunchBtn=['ACTIVE','PENDING','PAUSED','DRAFT'].includes(status)?`<button class="btn btn-light" type="button" data-action="launch-campaign-variants" data-id="${esc(c.id)}">Launch A/B Pack</button>`:'';
  const settleBtn=(status==='ACTIVE'||status==='PAUSED')&&remaining>0?`<button class="btn btn-light" type="button" data-action="stop-settle-campaign" data-id="${esc(c.id)}">Stop & Settle</button>`:'';
  const pacingBtn=`<button class="btn btn-light" type="button" data-action="campaign-pacing" data-id="${esc(c.id)}">Pacing</button>`;
  const insightsBtn=`<button class="btn btn-light" type="button" data-action="campaign-insights" data-id="${esc(c.id)}">Delivery insights</button>`;
  const preflightBtn=`<button class="btn btn-light" type="button" data-action="creative-preflight" data-id="${esc(c.id)}">Creative preflight</button>`;
  const comparisonBtn=c?.creative_payload?.variant_group_id?`<button class="btn btn-light" type="button" data-action="variant-comparison" data-id="${esc(c.id)}">Compare variants</button>`:'';
  const actionMarkup=[pacingBtn,insightsBtn,preflightBtn,comparisonBtn,variantPreviewBtn,variantLaunchBtn,settleBtn].filter(Boolean).join('');
  const emptyActions=!actionMarkup?'<span class="subtle">No actions</span>':'';
  return `<tr><td>${esc(c.title)}<div class="subtle">${esc(creativeMeta.formatLabel)} | Access: ${esc(creativeMeta.accessLabel)} | ${esc(c.ad_size||creativeMeta.size||'-')}</div></td><td>${esc(normalizePlatform(c.platform||'WEB'))}</td><td>${esc(toCategoryLabel(c.category||'GENERAL'))}</td><td>${inr(budget)}</td><td>${inr(spent)}</td><td>${inr(remaining)}</td><td>${esc(impressions.toLocaleString())}</td><td>${pill(c.status||'DRAFT')}${note?`<div class="subtle campaign-status-note">${esc(note)}</div>`:''}</td><td>${esc(campaignDateRange(c))}</td><td><div class="action-row">${actionMarkup}${emptyActions}</div></td></tr>`;
 }).join('');
 decorateCampaignSelection();
 annotateResponsiveTables();
}

function isIPv4Host(host){
 return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host||'');
}
function isLocalOrPrivateHost(host){
 const h=String(host||'').toLowerCase();
 if(!h)return true;
 if(['localhost','127.0.0.1','0.0.0.0','::1'].includes(h))return true;
 if(isIPv4Host(h)){
  const parts=h.split('.').map((p)=>Number(p));
  const [a,b]=parts;
  if(parts.some((n)=>!Number.isInteger(n)||n<0||n>255))return true;
  if(a===10)return true;
  if(a===127)return true;
  if(a===0)return true;
  if(a===192&&b===168)return true;
  if(a===172&&b>=16&&b<=31)return true;
  if(a===169&&b===254)return true;
 }
 return false;
}
function normalizePublicHttpsUrlInput(value,label='URL'){
 const raw=String(value||'').trim();
 if(!raw)return '';
 const withScheme=/^https?:\/\//i.test(raw)?raw:`https://${raw}`;
 let parsed;
 try{parsed=new URL(withScheme);}catch{throw new Error(`${label} is invalid. Use format like https://yourdomain.com`);}
 if(parsed.protocol!=='https:'){
  parsed.protocol='https:';
  if(parsed.port==='80')parsed.port='';
 }
 const host=String(parsed.hostname||'').replace(/^\.+/,'').replace(/\.+$/,'').toLowerCase();
 if(!host)throw new Error(`${label} is invalid. Domain is missing.`);
 if(isLocalOrPrivateHost(host))throw new Error(`Use a real public domain in ${label}. Localhost and IP addresses are not allowed.`);
 if(!host.includes('.')&&!host.endsWith('.onion'))throw new Error(`Use a valid public domain in ${label}. Example: https://yourdomain.com`);
 const port=parsed.port?`:${parsed.port}`:'';
 const path=(parsed.pathname||'/').replace(/\/{2,}/g,'/');
 return `https://${host}${port}${path}${parsed.search||''}${parsed.hash||''}`;
}
function normalizeLocalAssetUrl(value){
 const raw=String(value||'').trim();
 if(!raw)return '';
 if(typeof window==='undefined')return raw;
 try{
  const parsed=new URL(raw,window.location.origin);
  const pathname=String(parsed.pathname||'');
  const host=String(parsed.hostname||'').toLowerCase();
  const windowHost=String(window.location.hostname||'').toLowerCase();
  const isLocalHost=['localhost','127.0.0.1',windowHost].includes(host);
  if(pathname.startsWith('/uploads/')&&isLocalHost){
   return `${window.location.origin}${pathname}${parsed.search||''}${parsed.hash||''}`;
  }
  return parsed.href;
 }catch{
  return raw;
 }
}
function normalizeCampaignImageUrlInput(value){
 const raw=String(value||'').trim();
 if(!raw)return '';
 const localAssetUrl=normalizeLocalAssetUrl(raw);
 if(typeof window!=='undefined'){
  try{
   const parsed=new URL(localAssetUrl,window.location.origin);
   if(parsed.origin===window.location.origin&&String(parsed.pathname||'').startsWith('/uploads/')){
    return parsed.href;
   }
  }catch{}
 }
 return normalizePublicHttpsUrlInput(localAssetUrl,'Campaign creative asset URL');
}
function normalizeWebsiteUrlInput(value){
 const normalized=normalizePublicHttpsUrlInput(value,'Website URL');
 if(!normalized)return '';
 const parsed=new URL(normalized);
 if(parsed.hostname.split('.').length<2)throw new Error('Website URL must include a root domain and TLD. Example: https://yourdomain.com');
 return `${parsed.protocol}//${parsed.host}`;
}
function normalizeSitemapUrlInput(value){
 const normalized=normalizePublicHttpsUrlInput(value,'Sitemap URL');
 if(!normalized)return '';
 const parsed=new URL(normalized);
 const path=String(parsed.pathname||'').toLowerCase();
 if(!path.includes('sitemap')&&!path.endsWith('.xml'))throw new Error('Sitemap URL must point to a sitemap.xml-style path.');
 return normalized;
}
function ensureHttpsSnippet(snippet){
 const text=String(snippet||'').trim();
 if(!text)return '';
 if(typeof window==='undefined'||window.location.protocol!=='https:')return text;
 return text.replace(/(src=["'])http:\/\//gi,'$1https://');
}
function autoNormalizeUrlField(input,normalizer){
 if(!(input instanceof HTMLInputElement))return;
 input.addEventListener('blur',()=>{const value=String(input.value||'').trim();if(!value)return;try{input.value=normalizer(value);}catch{}});
}
function checkBadge(label,ok){return `<span class="mini-check ${ok?'ok':'missing'}">${esc(label)}: ${ok?'Connected':'Not Connected'}</span>`;}
function connectionBadge(label,ok){return `<span class="connection-pill ${ok?'connected':'missing'}">${esc(label)}</span>`;}
function pushWebsiteRuleBucket(map,websiteId,unit){
 let bucket=map.get(websiteId);
 if(!bucket){
  bucket=[];
  map.set(websiteId,bucket);
 }
 bucket.push(unit);
}
function websiteRuleCache(){
 const source=Array.isArray(state.adUnits)?state.adUnits:[];
 if(WEBSITE_RULE_CACHE_SOURCE===source&&WEBSITE_RULE_CACHE)return WEBSITE_RULE_CACHE;
 const cache={
  allByWebsite:new Map(),
  nonArchivedByWebsite:new Map(),
  activeAllByWebsite:new Map(),
  activeByWebsite:new Map(),
 };
 source.forEach((unit)=>{
  const websiteId=String(unit?.publisher_id||'').trim();
  if(!websiteId)return;
  pushWebsiteRuleBucket(cache.allByWebsite,websiteId,unit);
  if(!unit?.is_archived)pushWebsiteRuleBucket(cache.nonArchivedByWebsite,websiteId,unit);
  if(unit?.is_active)pushWebsiteRuleBucket(cache.activeAllByWebsite,websiteId,unit);
  if(unit?.is_active&&!unit?.is_archived)pushWebsiteRuleBucket(cache.activeByWebsite,websiteId,unit);
 });
 WEBSITE_RULE_CACHE_SOURCE=source;
 WEBSITE_RULE_CACHE=cache;
 return cache;
}
function websiteDeliveryRulesFor(websiteId,options={}){
 const normalizedId=String(websiteId||'').trim();
 if(!normalizedId)return [];
 const includeArchived=Boolean(options.includeArchived);
 const onlyActive=options.onlyActive!==false;
 const cache=websiteRuleCache();
 if(onlyActive&&includeArchived)return cache.activeAllByWebsite.get(normalizedId)||[];
 if(onlyActive)return cache.activeByWebsite.get(normalizedId)||[];
 if(includeArchived)return cache.allByWebsite.get(normalizedId)||[];
 return cache.nonArchivedByWebsite.get(normalizedId)||[];
}
function canConfigureWebsiteDelivery(w){
 const status=String(w?.status||'').toUpperCase();
 if(Boolean(w?.is_archived))return false;
 if(status==='BANNED')return false;
 return Boolean(w?.domain_verified)&&Boolean(String(w?.integration_code||'').trim());
}
function isAwaitingAdminApproval(w){
 const status=String(w?.status||'').toUpperCase();
 const checksReady=Boolean(w?.domain_verified)&&Boolean(w?.sitemap_url)&&Boolean(w?.sitemap_policy_verified)&&Boolean(w?.integration_snippet_verified)&&websiteDeliveryRulesFor(w?.id).length>0&&Boolean(w?.final_verification_checked_at);
 return status==='PENDING'&&checksReady&&!w?.verified_at;
}
function websiteProgressState(w){
 if(Boolean(w?.is_archived))return {completed:0,total:6,stepLabel:'Website deleted from active workspace.',isApproved:false};
 const status=String(w?.status||'').toUpperCase();
 const domainConnected=Boolean(w?.domain_verified);
 const sitemapConnected=domainConnected&&Boolean(w?.sitemap_url);
 const deliveryRulesConnected=canConfigureWebsiteDelivery(w)&&websiteDeliveryRulesFor(w?.id).length>0;
 const policyConnected=sitemapConnected&&Boolean(w?.sitemap_policy_verified);
 const installConnected=policyConnected&&Boolean(w?.integration_snippet_verified);
 const finalApproved=deliveryRulesConnected&&installConnected&&Boolean(w?.verified_at)&&status==='APPROVED';
 const checks=[domainConnected,sitemapConnected,deliveryRulesConnected,policyConnected,installConnected,finalApproved];
 const completed=checks.filter(Boolean).length;
 const total=checks.length;
 let stepLabel='All steps done';
 if(!checks[0])stepLabel='Step 1: Verify domain ownership';
 else if(!checks[1])stepLabel='Step 2: Add sitemap URL';
 else if(!checks[2])stepLabel='Step 3: Configure Ad Types';
 else if(!checks[3])stepLabel='Step 4: Pass policy scan';
 else if(!checks[4])stepLabel='Step 5: Detect install code';
 else if(!checks[5])stepLabel=isAwaitingAdminApproval(w)?'Step 6: Awaiting admin approval':'Step 6: Final approval';
 return {completed,total,stepLabel,isApproved:checks[5]};
}
function renderWebsiteChecklistCell(w){
 if(Boolean(w?.is_archived))return `<p class="muted action-note">Website deleted from active workspace. Historical records stay protected internally until retention-safe cleanup completes.</p>`;
 const domainVerified=Boolean(w.domain_verified);
 const sitemapAdded=Boolean(w.sitemap_url);
 const deliveryRulesConfigured=websiteDeliveryRulesFor(w?.id).length>0;
 const sitemapPolicy=Boolean(w.sitemap_policy_verified);
 const installCode=Boolean(w.integration_snippet_verified);
 const finalVerified=Boolean(w.verified_at)&&String(w.status||'').toUpperCase()==='APPROVED';
 const progress=websiteProgressState(w);
 return `<div class="check-grid">${checkBadge('1. Domain Ownership',domainVerified)}${checkBadge('2. Sitemap',sitemapAdded)}${checkBadge('3. Ad Types',deliveryRulesConfigured)}${checkBadge('4. Policies',sitemapPolicy)}${checkBadge('5. Install Code',installCode)}${checkBadge('6. Final Approval',finalVerified)}</div><p class="muted action-note">Progress: ${progress.completed}/${progress.total} | ${esc(progress.stepLabel)}</p>`;
}
function websiteNextStep(w){
 if(Boolean(w?.is_archived))return 'Website deleted from active workspace. Create or edit another website to continue serving.';
 if(!w?.domain_verified)return 'Step 1 pending: Run domain verification from primary button.';
 if(!w?.sitemap_url)return 'Step 2 pending: Add sitemap URL and save.';
 if(websiteDeliveryRulesFor(w?.id).length<1)return 'Step 3 pending: Add at least one approved ad type before Final Verify.';
 if(!w?.sitemap_policy_verified)return 'Step 4 pending: Run Final Verify to validate sitemap policy pages.';
 if(!w?.integration_snippet_verified)return 'Step 5 pending: Open Install Code and publish universal snippet.';
 if(isAwaitingAdminApproval(w))return 'Step 6 in progress: Approval request sent. Wait for admin approval.';
 if(String(w?.status||'').toUpperCase()!=='APPROVED'||!w?.verified_at)return 'Step 6 pending: Run Final Verify to submit approval request.';
 return 'All steps connected. Website is live for ad serving.';
}
function isWebsiteFinalApprovedForDelivery(w){
 return Boolean(w?.domain_verified)&&Boolean(w?.sitemap_policy_verified)&&Boolean(w?.integration_snippet_verified)&&Boolean(w?.verified_at)&&String(w?.status||'').toUpperCase()==='APPROVED';
}
const CUSTOM_AD_LIBRARY={
 DISPLAY:{
  label:'Display Ads',
  summary:'Dedicated page-load placements for fixed top banners, footer slots, and other always-visible positions.',
  recommendedPlacement:'fixed_top',
  defaultLayout:'DISPLAY_STANDARD',
  layouts:[
   {key:'DISPLAY_STANDARD',label:'Display Standard',description:'One stable display creative that appears in a fixed visible slot.',sizes:{WEB:'728x120',APP:'1080x320'}},
  ],
 },
 IN_FEED:{
  label:'In-feed Ads',
  summary:'Scroll-triggered placements that appear between feed blocks, content cards, or app timelines after the visitor moves deeper into content.',
  recommendedPlacement:'scroll_inline',
  defaultLayout:'FEED_STANDARD',
  layouts:[
   {key:'FEED_STANDARD',label:'Feed Standard',description:'Compact feed card designed to appear naturally between content blocks.',sizes:{WEB:'360x320',APP:'720x720'}},
   {key:'ARTICLE_INLINE',label:'Article Inline',description:'Text-friendly inline card tuned for editorial content and blog reading flow.',sizes:{WEB:'640x320',APP:'720x480'}},
   {key:'STORY_STREAM',label:'Story Stream',description:'Wider card for timeline, content stream, and story-led mobile layouts.',sizes:{WEB:'720x420',APP:'1080x1080'}},
  ],
 },
 MULTIPLEX:{
  label:'Multiplex Ads',
  summary:'Shared grid walls that show many advertisers together in one responsive recommendation area.',
  recommendedPlacement:'grid_wall',
  defaultLayout:'MULTIPLEX_GRID',
  layouts:[
   {key:'MULTIPLEX_GRID',label:'Multiplex Grid',description:'Responsive grid where this campaign can appear beside many other advertisers.',sizes:{WEB:'960x320',APP:'1080x720'}},
   {key:'DISCOVERY_CLUSTER',label:'Discovery Cluster',description:'Recommendation-style board for product discovery, related content, and sponsored suggestions.',sizes:{WEB:'900x600',APP:'1080x1350'}},
   {key:'CATALOG_WALL',label:'Catalog Wall',description:'Dense tile layout for browsing multiple offers inside one monetization block.',sizes:{WEB:'1200x600',APP:'1080x1440'}},
  ],
 },
};
const CUSTOM_PREVIEW_TARGETS={
 DISPLAY:{launchWidth:470,launchHeight:220,editorWidth:320,editorHeight:190},
 IN_FEED:{launchWidth:380,launchHeight:320,editorWidth:300,editorHeight:245},
 MULTIPLEX:{launchWidth:430,launchHeight:255,editorWidth:315,editorHeight:215},
};
function normalizeCustomAdFormat(value,fallback='DISPLAY'){
 const normalized=String(value||'').trim().toUpperCase().replace(/[^A-Z]+/g,'_').replace(/^_+|_+$/g,'');
 if(normalized==='IN_ARTICLE')return 'IN_FEED';
 return CUSTOM_AD_LIBRARY[normalized]?normalized:fallback;
}
function normalizeCustomBuilderMode(value){
 const normalized=String(value||'').trim().toUpperCase();
 return normalized==='RECOMMENDED'?'RECOMMENDED':'MANUAL';
}
function normalizeCustomLayoutKey(value){
 return String(value||'').trim().toUpperCase().replace(/[^A-Z0-9]+/g,'_').replace(/^_+|_+$/g,'');
}
function customAdFormatConfig(formatKey){
 return CUSTOM_AD_LIBRARY[normalizeCustomAdFormat(formatKey)];
}
function customAdLayoutConfig(formatKey,layoutKey){
 const format=customAdFormatConfig(formatKey);
 const normalized=normalizeCustomLayoutKey(layoutKey||format.defaultLayout);
 return format.layouts.find((layout)=>layout.key===normalized)||format.layouts[0];
}
function normalizePreviewTextPosition(value,formatKey='DISPLAY',layoutKey=''){
 const normalized=String(value||'AUTO').trim().toUpperCase();
 if(['BELOW','SIDE'].includes(normalized))return normalized;
 void layoutKey;
 const format=normalizeCustomAdFormat(formatKey);
 if(format==='MULTIPLEX')return 'BELOW';
 return 'SIDE';
}
function normalizeCustomAdFormatList(value,fallback=[]){
 const source=Array.isArray(value)?value:(value?[value]:fallback);
 const seen=new Set();
 return source
  .map((entry)=>normalizeCustomAdFormat(entry||''))
  .filter((entry)=>['DISPLAY','IN_FEED','MULTIPLEX'].includes(entry))
  .filter((entry)=>Boolean(entry)&&!seen.has(entry)&&(seen.add(entry),true));
}
function normalizePreviewContentWidth(value,formatKey='DISPLAY'){
 const normalized=String(value||'AUTO').trim().toUpperCase();
 if(['FIT','FULL'].includes(normalized))return normalized;
 return 'FIT';
}
function normalizePreviewMediaFit(value){
 const normalized=String(value||'COVER').trim().toUpperCase();
 return normalized==='CONTAIN'?'CONTAIN':'COVER';
}
function normalizePreviewImageShape(value){
 const normalized=String(value||'SHARP').trim().toUpperCase();
 if(['SHARP','ROUNDED','SOFT'].includes(normalized))return normalized;
 return 'SHARP';
}
function normalizePreviewImageTone(value){
 const normalized=String(value||'NATURAL').trim().toUpperCase();
 if(['NATURAL','WARM','COOL','MONO'].includes(normalized))return normalized;
 return 'NATURAL';
}
function normalizePreviewImageFrame(value){
 const normalized=String(value||'NONE').trim().toUpperCase();
 if(['NONE','BORDER','FLOAT'].includes(normalized))return normalized;
 return 'NONE';
}
function normalizePreviewTextAlign(value){
 const normalized=String(value||'LEFT').trim().toUpperCase();
 return normalized==='CENTER'?'CENTER':'LEFT';
}
function normalizePreviewHeadlineScale(value){
 const normalized=String(value||'MD').trim().toUpperCase();
 if(['SM','MD','LG'].includes(normalized))return normalized;
 return 'MD';
}
function normalizePreviewBodyStyle(value){
 const normalized=String(value||'SOFT').trim().toUpperCase();
 return normalized==='STRONG'?'STRONG':'SOFT';
}
function normalizePreviewCtaStyle(value){
 const normalized=String(value||'SOLID').trim().toUpperCase();
 return normalized==='OUTLINE'?'OUTLINE':'SOLID';
}
function sanitizeCustomAdDimension(value,min,max){
 const parsed=Math.floor(Number(value));
 if(!Number.isFinite(parsed))return 0;
 return Math.min(max,Math.max(min,parsed));
}
function resolveCustomAdSize(widthValue,heightValue){
 const width=sanitizeCustomAdDimension(widthValue,120,1920);
 const height=sanitizeCustomAdDimension(heightValue,90,1600);
 if(!width||!height)return null;
 return {width,height,label:`${width}x${height}`};
}
function resolvePreviewBlockSize(widthValue,heightValue,widthMin,widthMax,heightMin,heightMax){
 const width=sanitizeCustomAdDimension(widthValue,widthMin,widthMax);
 const height=sanitizeCustomAdDimension(heightValue,heightMin,heightMax);
 if(!width&&!height)return null;
 return {
  width:width||0,
  height:height||0,
 };
}
function normalizePreviewContentGap(value){
 const parsed=Math.floor(Number(value));
 if(!Number.isFinite(parsed))return 12;
 return Math.min(64,Math.max(0,parsed));
}
function normalizePreviewContentBalance(value){
 const normalized=String(value||'AUTO').trim().toUpperCase();
 if(['AUTO','BALANCED','IMAGE_LARGE','TEXT_LARGE'].includes(normalized))return normalized;
 return 'AUTO';
}
function recommendPreviewContentGap(input={}){
 const width=Math.max(120,Math.round(Number(input.width)||0)||420);
 const height=Math.max(90,Math.round(Number(input.height)||0)||280);
 const textPosition=String(input.textPosition||'BELOW').trim().toUpperCase()==='SIDE'?'SIDE':'BELOW';
 const formatKey=normalizeCustomAdFormat(input.formatKey||'DISPLAY');
 if(textPosition==='SIDE'){
  if(width>=900)return 18;
  if(width>=640)return 14;
  if(width>=420)return 12;
  return 8;
 }
 if(formatKey==='MULTIPLEX')return 10;
 if(height>=320)return 14;
 if(height>=220)return 12;
 return 8;
}
function resolvePreviewBaseDimensions(formatKey,customSize,sizeLabel){
 const fallbackWidth=formatKey==='MULTIPLEX'?960:formatKey==='IN_FEED'?360:728;
 const fallbackHeight=formatKey==='MULTIPLEX'?320:formatKey==='IN_FEED'?320:120;
 const width=customSize?.width||Number(String(sizeLabel||'').split('x')[0])||fallbackWidth;
 const height=customSize?.height||Number(String(sizeLabel||'').split('x')[1])||fallbackHeight;
 return {
  width:Math.max(120,Math.round(width)),
  height:Math.max(90,Math.round(height)),
 };
}
function recommendPreviewDesignProfile(input={}){
 const formatKey=normalizeCustomAdFormat(input.formatKey||'DISPLAY');
 const width=Math.max(120,Math.round(Number(input.width)||0)||420);
 const height=Math.max(90,Math.round(Number(input.height)||0)||280);
 const ratio=width/Math.max(height,1);
 const useSideLayout=formatKey!=='MULTIPLEX'&&(width>=460||(ratio>=2&&width>=360&&height>=90));
 const textPosition=useSideLayout?'SIDE':'BELOW';
 const mediaFit=ratio>=4.2?'CONTAIN':'COVER';
 const imageShape='SHARP';
 const imageTone='NATURAL';
 const imageFrame='NONE';
 const textAlign='LEFT';
 const headlineScale='MD';
 const bodyStyle='SOFT';
 const ctaStyle='SOLID';
 return {textPosition,mediaFit,imageShape,imageTone,imageFrame,textAlign,headlineScale,bodyStyle,ctaStyle};
}
function clampPreviewSideWidths(imageWidth,textWidth,availableWidth,gap){
 const safeAvailable=Math.max(132,Math.round(Number(availableWidth)||0)-Math.max(0,Math.round(Number(gap)||0)));
 const minImage=Math.max(56,Math.floor(safeAvailable*0.34));
 const minText=Math.max(68,Math.floor(safeAvailable*0.3));
 let nextImage=Math.round(Number(imageWidth)||safeAvailable*0.46);
 let nextText=Math.round(Number(textWidth)||safeAvailable-nextImage);
 nextImage=Math.max(minImage,nextImage);
 nextText=Math.max(minText,nextText);
 const total=nextImage+nextText;
 if(total>safeAvailable){
  const overflow=total-safeAvailable;
  const imageReducible=Math.max(0,nextImage-minImage);
  const textReducible=Math.max(0,nextText-minText);
  const totalReducible=imageReducible+textReducible;
  if(totalReducible>0){
   const imageCut=Math.min(imageReducible,Math.round(overflow*(imageReducible/totalReducible)));
   nextImage-=imageCut;
   nextText-=Math.min(textReducible,overflow-imageCut);
  }
 }
 if(nextImage+nextText<safeAvailable){
  nextText+=safeAvailable-(nextImage+nextText);
 }
 if(nextImage+nextText>safeAvailable){
  nextText=Math.max(minText,safeAvailable-nextImage);
 }
 if(nextImage+nextText>safeAvailable){
  nextImage=Math.max(minImage,safeAvailable-nextText);
 }
 return {imageWidth:nextImage,textWidth:nextText};
}
function clampPreviewStackHeights(imageHeight,textHeight,availableHeight,gap){
 const safeAvailable=Math.max(40,Math.round(Number(availableHeight)||0)-Math.max(0,Math.round(Number(gap)||0)));
 const minImage=Math.max(20,Math.floor(safeAvailable*0.5));
 const minText=Math.max(14,Math.floor(safeAvailable*0.22));
 let nextImage=Math.max(minImage,Math.round(Number(imageHeight)||0));
 let nextText=Math.max(minText,Math.round(Number(textHeight)||0));
 const maxCombined=Math.max(minImage+minText,safeAvailable);
 if(nextImage+nextText>maxCombined){
  const scale=maxCombined/Math.max(nextImage+nextText,1);
  nextImage=Math.max(minImage,Math.floor(nextImage*scale));
  nextText=Math.max(minText,maxCombined-nextImage);
  if(nextImage+nextText>maxCombined){
   nextImage=Math.max(minImage,maxCombined-nextText);
  }
 }
 nextImage=Math.min(nextImage,Math.max(minImage,maxCombined-minText));
 nextText=Math.min(nextText,Math.max(minText,maxCombined-nextImage));
 return {imageHeight:nextImage,textHeight:nextText};
}
function recommendPreviewBlockMetrics(input={}){
 const formatKey=normalizeCustomAdFormat(input.formatKey||'DISPLAY');
 const width=Math.max(120,Math.round(Number(input.width)||0)||420);
 const height=Math.max(90,Math.round(Number(input.height)||0)||280);
 const textPosition=String(input.textPosition||'BELOW').trim().toUpperCase()==='SIDE'?'SIDE':'BELOW';
 const contentBalance=normalizePreviewContentBalance(input.contentBalance);
 const gap=input.gap===undefined||input.gap===null||input.gap===''
  ?recommendPreviewContentGap({formatKey,width,height,textPosition})
  :normalizePreviewContentGap(input.gap);
 if(textPosition==='SIDE'){
  const availableWidth=Math.max(144,width-8);
  const availableHeight=Math.max(52,height-(formatKey==='IN_FEED'?46:36));
  let imageRatio=formatKey==='IN_FEED'?0.56:0.6;
  if(contentBalance==='BALANCED')imageRatio=0.5;
  if(contentBalance==='IMAGE_LARGE')imageRatio=formatKey==='IN_FEED'?0.68:0.72;
  if(contentBalance==='TEXT_LARGE')imageRatio=formatKey==='IN_FEED'?0.4:0.34;
  const recommendedImageWidth=Math.round(availableWidth*imageRatio);
  const recommendedTextWidth=Math.max(68,availableWidth-recommendedImageWidth-gap);
  const widths=clampPreviewSideWidths(recommendedImageWidth,recommendedTextWidth,availableWidth,gap);
  return {
   imageWidth:widths.imageWidth,
   imageHeight:availableHeight,
   textWidth:widths.textWidth,
   textHeight:availableHeight,
   gap,
  };
 }
 const availableWidth=Math.max(102,width-8);
 const chrome=formatKey==='MULTIPLEX'?50:formatKey==='IN_FEED'?44:38;
 const availableHeight=Math.max(44,height-chrome);
 let imageRatio=formatKey==='IN_FEED'?0.6:0.66;
 if(contentBalance==='BALANCED')imageRatio=formatKey==='IN_FEED'?0.56:0.6;
 if(contentBalance==='IMAGE_LARGE')imageRatio=formatKey==='IN_FEED'?0.76:0.8;
 if(contentBalance==='TEXT_LARGE')imageRatio=formatKey==='IN_FEED'?0.42:0.36;
 const recommendedImageHeight=Math.round(availableHeight*imageRatio);
 const recommendedTextHeight=Math.max(14,availableHeight-recommendedImageHeight-gap);
 const heights=clampPreviewStackHeights(recommendedImageHeight,recommendedTextHeight,availableHeight,gap);
 return {
  imageWidth:availableWidth,
  imageHeight:heights.imageHeight,
  textWidth:availableWidth,
  textHeight:heights.textHeight,
  gap,
 };
}
function resolvePreviewBlockMetrics(input={}){
 const recommended=recommendPreviewBlockMetrics(input);
 const formatKey=normalizeCustomAdFormat(input.formatKey||'DISPLAY');
 const width=Math.max(120,Math.round(Number(input.width)||0)||420);
 const height=Math.max(90,Math.round(Number(input.height)||0)||280);
 const textPosition=String(input.textPosition||recommended.textPosition||'BELOW').trim().toUpperCase()==='SIDE'?'SIDE':'BELOW';
 const gap=input.gap===undefined||input.gap===null||input.gap===''
  ?recommended.gap
  :normalizePreviewContentGap(input.gap);
 if(textPosition==='SIDE'){
  const availableWidth=Math.max(144,width-8);
  const availableHeight=Math.max(52,height-(formatKey==='IN_FEED'?46:36));
  const widths=clampPreviewSideWidths(recommended.imageWidth,recommended.textWidth,availableWidth,gap);
  const rowHeight=Math.max(52,availableHeight);
  return {
   imageWidth:widths.imageWidth,
   imageHeight:rowHeight,
   textWidth:widths.textWidth,
   textHeight:rowHeight,
   gap,
  };
 }
 const availableWidth=Math.max(102,width-8);
 const chrome=formatKey==='MULTIPLEX'?50:formatKey==='IN_FEED'?44:38;
 const availableHeight=Math.max(44,height-chrome);
 const heights=clampPreviewStackHeights(recommended.imageHeight,recommended.textHeight,availableHeight,gap);
 const commonWidth=Math.min(Math.max(140,recommended.imageWidth||availableWidth),availableWidth);
 return {
  imageWidth:commonWidth,
  imageHeight:heights.imageHeight,
  textWidth:commonWidth,
  textHeight:heights.textHeight,
  gap,
 };
}
function customAdSelectionToken(formatKey,layoutKey,mode){
 return `custom::${normalizeCustomAdFormat(formatKey).toLowerCase()}::${normalizeCustomLayoutKey(layoutKey||customAdFormatConfig(formatKey).defaultLayout).toLowerCase()}::${normalizeCustomBuilderMode(mode).toLowerCase()}`;
}
function parseCustomAdSelectionToken(value){
 const raw=String(value||'').trim();
 if(!raw.startsWith('custom::'))return {};
 const parts=raw.split('::');
 return {
  formatKey:normalizeCustomAdFormat(parts[1]||'DISPLAY'),
  layoutKey:normalizeCustomLayoutKey(parts[2]||''),
  mode:normalizeCustomBuilderMode(parts[3]||'RECOMMENDED'),
 };
}
function asObjectRecord(value){
 return value&&typeof value==='object'&&!Array.isArray(value)?value:{};
}
function formatPreviewDisplayUrl(targetUrl){
 const raw=String(targetUrl||'').trim();
 if(raw){
  try{
   const base=typeof window!=='undefined'&&window.location&&window.location.origin?window.location.origin:'https://zynclick.online';
   const parsed=new URL(raw,base);
   const host=String(parsed.hostname||'').trim().replace(/^www\./i,'');
   if(host){
    const cleanPath=String(parsed.pathname||'/').replace(/\/+/g,'/').replace(/\/$/,'');
    const pathSegments=cleanPath&&cleanPath!=='/'?cleanPath.split('/').filter(Boolean).slice(0,2):[];
    const candidate=`https://${host}${pathSegments.length?`/${pathSegments.join('/')}`:''}`;
    return candidate.length>56?`${candidate.slice(0,53)}...`:candidate;
   }
  }catch{}
 }
 return '';
}
function formatPreviewMultilineHtml(value){
 return esc(String(value||'')).replace(/\r?\n/g,'<br>');
}
function customAdExperienceMeta(input){
 const record=asObjectRecord(input);
 const prefs=asObjectRecord(record.display_preferences);
 const hasOwnPref=(key)=>Object.prototype.hasOwnProperty.call(prefs,key);
 const pickTextPref=(key,fallback='')=>{
  if(hasOwnPref(key))return String(prefs[key]??'').trim();
  return String(fallback||'').trim();
 };
 const parsed=parseCustomAdSelectionToken(record.placement);
 const primaryFormatKey=normalizeCustomAdFormat(prefs.primary_format||prefs.ad_format||parsed.formatKey||'DISPLAY');
 const enabledFormats=normalizeCustomAdFormatList(prefs.enabled_formats,[primaryFormatKey]);
 if(!enabledFormats.includes(primaryFormatKey))enabledFormats.unshift(primaryFormatKey);
 const formatKey=primaryFormatKey;
 const format=customAdFormatConfig(formatKey);
 const mode=normalizeCustomBuilderMode(prefs.builder_mode||parsed.mode||'RECOMMENDED');
 const layout=customAdLayoutConfig(formatKey,prefs.layout||parsed.layoutKey||format.defaultLayout);
 const platform=normalizePlatform(record.platform||'WEB');
 const customSize=resolveCustomAdSize(prefs.custom_width||prefs.custom_size?.width,prefs.custom_height||prefs.custom_size?.height);
 const size=customSize?.label||String((layout.sizes&&layout.sizes[platform])||layout.sizes?.WEB||'300x250');
 const enabledFormatLabels=enabledFormats.map((key)=>customAdFormatConfig(key).label);
 const renderText=prefs.render_text!==false&&Boolean(pickTextPref('headline','')||pickTextPref('secondary_title','')||pickTextPref('description','')||pickTextPref('cta_label','')||pickTextPref('brand_name',''));
 const creativeMode=String(prefs.creative_mode||'').trim().toUpperCase();
 const mediaType=detectCreativeAssetKindFromUrl(String(record.image_url||prefs.image_url||'').trim())||String(prefs.media_type||'IMAGE').trim().toUpperCase();
 const imageOnly=creativeMode==='IMAGE_ONLY'||!renderText;
 const mediaFitPref=imageOnly?'CONTAIN':prefs.media_fit;
 return {
  formatKey,
  formatLabel:format.label,
  formatSummary:format.summary,
  mode,
  modeLabel:enabledFormats.length>1?'Multi-Placement':'Single Placement',
  layoutKey:layout.key,
  layoutLabel:layout.label,
  layoutDescription:layout.description,
  size,
  customSize,
  platform,
  primaryFormatKey,
  enabledFormats,
  enabledFormatLabels,
  accessLabel:enabledFormatLabels.join(' + '),
  recommendedPlacement:format.recommendedPlacement,
  selectionToken:customAdSelectionToken(formatKey,layout.key,mode),
  selectionKey:String(prefs.selection_key||`${formatKey.toLowerCase()}-${layout.key.toLowerCase()}-${platform.toLowerCase()}`),
  cardStyle:String(prefs.card_style||'').trim(),
  brandName:pickTextPref('brand_name',''),
  sponsorLabel:pickTextPref('sponsor_label','Sponsored'),
  headline:pickTextPref('headline',''),
  description:pickTextPref('description',''),
  ctaLabel:pickTextPref('cta_label',''),
  placementHint:String(prefs.placement_hint||format.recommendedPlacement||'homepage_top'),
  allowPlatformRecommendations:Boolean(prefs.allow_platform_recommendations),
  recommendedGroup:String(prefs.recommended_group||`${platform.toLowerCase()}_${formatKey.toLowerCase()}_${mode.toLowerCase()}`),
  mediaType:String(prefs.media_type||mediaType||'IMAGE').trim().toUpperCase(),
  previewTheme:String(prefs.preview_theme||'sunrise'),
  textPosition:normalizePreviewTextPosition(prefs.text_position,formatKey,layout.key),
  contentWidth:normalizePreviewContentWidth(prefs.content_width,formatKey),
  mediaFit:normalizePreviewMediaFit(mediaFitPref),
  contentBalance:normalizePreviewContentBalance(prefs.content_balance),
  imageOnly,
  contentGap:12,
 };
}
function normalizeRuleSlug(value){
 const raw=String(value||'').trim().toLowerCase();
 if(!raw)return '';
 return raw.replace(/^https?:\/\//,'').replace(/^www\./,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
}
function sanitizeCampaignCreativePayloadForSubmit(payload){
 const raw=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload:{};
 const cleaned={};
 Object.entries(raw).forEach(([key,value])=>{
  if(value===undefined||value===null)return;
  if(typeof value==='string'){
   const trimmed=value.trim();
   if(!trimmed)return;
   cleaned[key]=trimmed;
   return;
  }
  if(Array.isArray(value)){
   if(!value.length)return;
   cleaned[key]=value;
   return;
  }
  cleaned[key]=value;
 });
 const renderText=cleaned.render_text!==false;
 if(!renderText){
  delete cleaned.headline;
  delete cleaned.secondary_title;
  delete cleaned.description;
  delete cleaned.cta_label;
  delete cleaned.brand_name;
 }
 return cleaned;
}
function formatDeliveryRuleName(rule,websiteDomain=''){
 const meta=customAdExperienceMeta(rule);
 const rawName=String(rule?.name||'').trim();
 const rawSlug=normalizeRuleSlug(rawName);
 const domainSlug=normalizeRuleSlug(websiteDomain);
 const formatSlug=String(meta.formatKey||'display').toLowerCase().replace(/_/g,'-');
 const layoutSlug=String(meta.layoutKey||'standard').toLowerCase().replace(/_/g,'-');
 const platformSlug=String(meta.platform||rule?.platform||'WEB').toLowerCase();
 const autoGeneratedSuffixes=[
  `${formatSlug}-${layoutSlug}-${platformSlug}`,
  `${formatSlug}-${layoutSlug}`,
  `${formatSlug}-${platformSlug}`,
 ];
 const looksAutoGenerated=Boolean(rawSlug)&&((Boolean(domainSlug)&&(rawSlug===domainSlug||rawSlug.startsWith(`${domainSlug}-`)))||autoGeneratedSuffixes.some((suffix)=>rawSlug===suffix||rawSlug.endsWith(`-${suffix}`)));
 const fallbackLabel=[meta.formatLabel,meta.layoutLabel].filter((value,index,list)=>value&&list.indexOf(value)===index).join(' ');
 return rawName&&!looksAutoGenerated?rawName:(fallbackLabel||'Rule');
}
function formatPreviewTextPositionLabel(value){
 const normalized=normalizePreviewTextPosition(value);
 return normalized==='SIDE'?'Beside image':'Below image';
}
function campaignDraftStorageKey(){
 return STORAGE_KEYS.campaignDraft;
}
function normalizePreviewVideoSeekTime(duration){
 const safeDuration=Number(duration);
 if(!Number.isFinite(safeDuration)||safeDuration<=0)return 0.08;
 return Math.max(0,Math.min(Math.max(0.04,safeDuration*0.5),Math.max(0,safeDuration-0.01)));
}
function shouldUsePreviewVideoCrossOrigin(source){
 const value=String(source||'').trim();
 if(!value||value.startsWith('blob:')||value.startsWith('data:')||value.startsWith('/'))return false;
 try{
  const parsed=new URL(value,window.location.href);
  if(parsed.origin===window.location.origin)return false;
  return /^https?:$/i.test(parsed.protocol);
 }catch{
  return false;
 }
}
function mountLivePreviewVideoFrame(node,source){
 if(!(node instanceof HTMLElement))return false;
 const url=String(source||'').trim();
 if(!url||typeof HTMLVideoElement==='undefined')return false;
 let video=node.querySelector('.custom-ad-preview-video-frame-media');
 if(video instanceof HTMLVideoElement){
  node.classList.add('has-live-video');
  node.classList.add('is-ready');
  node.classList.remove('is-fallback');
  return true;
 }
 video=document.createElement('video');
 video.className='custom-ad-preview-video-frame-media';
 video.muted=true;
 video.defaultMuted=true;
 video.playsInline=true;
 video.preload='metadata';
 video.autoplay=false;
 video.controls=false;
 video.loop=false;
 video.setAttribute('aria-hidden','true');
 video.setAttribute('disablepictureinpicture','true');
 video.setAttribute('disableremoteplayback','true');
 if(shouldUsePreviewVideoCrossOrigin(url))video.crossOrigin='anonymous';
 let ready=false;
 let seekStarted=false;
 const markReady=()=>{
  if(ready)return;
  ready=true;
  node.classList.add('has-live-video');
  node.classList.add('is-ready');
  node.classList.remove('is-fallback');
  node.classList.remove('is-loading');
  try{video.pause();}catch{}
 };
 const markFailed=()=>{
  if(video instanceof HTMLVideoElement&&video.isConnected)video.remove();
  node.classList.remove('has-live-video');
  node.classList.add('is-fallback');
  node.classList.remove('is-loading');
 };
 const seekToPreviewFrame=()=>{
  if(seekStarted)return;
  seekStarted=true;
  try{
   const targetTime=normalizePreviewVideoSeekTime(video.duration);
   if(targetTime>0.05){
    video.currentTime=targetTime;
    return;
   }
  }catch{}
  markReady();
 };
 video.addEventListener('loadedmetadata',seekToPreviewFrame,{once:true});
 video.addEventListener('loadeddata',()=>{if(!seekStarted)seekToPreviewFrame();else markReady();});
 video.addEventListener('canplay',markReady);
 video.addEventListener('seeked',markReady,{once:true});
 video.addEventListener('error',markFailed,{once:true});
 node.prepend(video);
 video.src=url;
 try{video.load();}catch{}
 node.classList.add('has-live-video');
 return true;
}
function buildVideoFrameSnapshot(url){
 const source=String(url||'').trim();
 if(!source||typeof document==='undefined'||typeof HTMLVideoElement==='undefined')return Promise.resolve('');
 return new Promise((resolve)=>{
  const video=document.createElement('video');
  let settled=false;
  let seekStarted=false;
  const finish=(value='')=>{
   if(settled)return;
   settled=true;
   window.clearTimeout(timeoutId);
   video.pause();
   video.removeAttribute('src');
   try{video.load();}catch{}
   resolve(String(value||'').trim());
  };
  const drawFrame=()=>{
   const frameWidth=Math.max(1,Number(video.videoWidth||0));
   const frameHeight=Math.max(1,Number(video.videoHeight||0));
   if(frameWidth<2||frameHeight<2){
    finish('');
    return;
   }
   try{
    const canvas=document.createElement('canvas');
    const renderWidth=Math.min(frameWidth,960);
    const renderHeight=Math.max(1,Math.round(renderWidth*(frameHeight/frameWidth)));
    canvas.width=renderWidth;
    canvas.height=renderHeight;
    const ctx=canvas.getContext('2d');
    if(!ctx){
     finish('');
     return;
    }
    ctx.drawImage(video,0,0,renderWidth,renderHeight);
    finish(canvas.toDataURL('image/jpeg',0.84));
   }catch{
    finish('');
   }
  };
  const seekToMiddle=()=>{
   if(seekStarted||settled)return;
   seekStarted=true;
   try{
    const targetTime=normalizePreviewVideoSeekTime(video.duration);
    if(targetTime<=0.05){
     drawFrame();
     return;
    }
    video.currentTime=targetTime;
   }catch{
    drawFrame();
   }
  };
  const timeoutId=window.setTimeout(()=>finish(''),4800);
  video.muted=true;
  video.defaultMuted=true;
  video.preload='auto';
  video.playsInline=true;
  if(shouldUsePreviewVideoCrossOrigin(source))video.crossOrigin='anonymous';
  video.addEventListener('loadedmetadata',seekToMiddle,{once:true});
  video.addEventListener('loadeddata',()=>{if(!seekStarted)seekToMiddle();});
  video.addEventListener('seeked',drawFrame,{once:true});
  video.addEventListener('error',()=>finish(''),{once:true});
  video.src=source;
 });
}
function loadPreviewVideoFrame(url){
 const source=String(url||'').trim();
 if(!source)return Promise.resolve('');
 if(PREVIEW_VIDEO_FRAME_CACHE.has(source))return Promise.resolve(String(PREVIEW_VIDEO_FRAME_CACHE.get(source)||''));
 if(PREVIEW_VIDEO_FRAME_TASKS.has(source))return PREVIEW_VIDEO_FRAME_TASKS.get(source);
 const task=buildVideoFrameSnapshot(source)
  .then((snapshot)=>{
   const normalized=String(snapshot||'').trim();
   PREVIEW_VIDEO_FRAME_CACHE.set(source,normalized);
   PREVIEW_VIDEO_FRAME_TASKS.delete(source);
   return normalized;
  })
  .catch(()=>{
   PREVIEW_VIDEO_FRAME_CACHE.set(source,'');
   PREVIEW_VIDEO_FRAME_TASKS.delete(source);
   return '';
  });
 PREVIEW_VIDEO_FRAME_TASKS.set(source,task);
 return task;
}
function hydratePreviewVideoFrame(node){
 if(!(node instanceof HTMLElement))return;
 const source=String(node.dataset.previewVideoFrameUrl||'').trim();
 if(!source||node.dataset.boundPreviewVideoFrame==='1')return;
 node.dataset.boundPreviewVideoFrame='1';
 node.classList.add('is-loading');
 const applySnapshot=(snapshotUrl='')=>{
  node.classList.remove('is-loading');
  const nextUrl=String(snapshotUrl||'').trim();
  let image=node.querySelector('.custom-ad-preview-video-frame-image');
  const liveVideo=node.querySelector('.custom-ad-preview-video-frame-media');
  if(nextUrl){
   if(liveVideo instanceof HTMLVideoElement)liveVideo.remove();
   if(!(image instanceof HTMLImageElement)){
    image=document.createElement('img');
    image.className='custom-ad-preview-video-frame-image';
    image.alt='';
    image.decoding='async';
    node.prepend(image);
   }
   image.src=nextUrl;
   node.classList.remove('has-live-video');
   node.classList.remove('is-fallback');
   node.classList.add('is-ready');
   return;
  }
  if(image instanceof HTMLImageElement)image.remove();
  if(liveVideo instanceof HTMLVideoElement)liveVideo.remove();
  if(mountLivePreviewVideoFrame(node,source))return;
  node.classList.remove('has-live-video');
  node.classList.add('is-fallback');
 };
 const cached=String(PREVIEW_VIDEO_FRAME_CACHE.get(source)||'').trim();
 if(cached){
  applySnapshot(cached);
  return;
 }
 loadPreviewVideoFrame(source).then((snapshotUrl)=>{
  if(!node.isConnected)return;
  applySnapshot(snapshotUrl);
 });
}
function renderCustomAdPreviewCard(options={}){
 const meta=customAdExperienceMeta(options);
 const previewPrefs=asObjectRecord(options.display_preferences);
 const baseDimensions=resolvePreviewBaseDimensions(meta.formatKey,meta.customSize,meta.size);
 const recommendedProfile=recommendPreviewDesignProfile({formatKey:meta.formatKey,width:baseDimensions.width,height:baseDimensions.height});
 const resolvedTextPosition=normalizePreviewTextPosition(meta.textPosition||recommendedProfile.textPosition,meta.formatKey,meta.layoutKey);
 const resolvedMediaFit=normalizePreviewMediaFit(meta.mediaFit||recommendedProfile.mediaFit);
 const resolvedImageShape=normalizePreviewImageShape(recommendedProfile.imageShape);
 const resolvedImageTone=normalizePreviewImageTone(recommendedProfile.imageTone);
 const resolvedImageFrame=normalizePreviewImageFrame(recommendedProfile.imageFrame);
 const resolvedTextAlign=normalizePreviewTextAlign(recommendedProfile.textAlign);
 const resolvedHeadlineScale=normalizePreviewHeadlineScale(recommendedProfile.headlineScale);
 const resolvedBodyStyle=normalizePreviewBodyStyle(recommendedProfile.bodyStyle);
 const resolvedCtaStyle=normalizePreviewCtaStyle(recommendedProfile.ctaStyle);
  const blockMetrics=resolvePreviewBlockMetrics({
  formatKey:meta.formatKey,
  width:baseDimensions.width,
  height:baseDimensions.height,
  textPosition:resolvedTextPosition,
  contentBalance:meta.contentBalance,
 });
 const layoutSlug=meta.layoutKey.toLowerCase().replace(/_/g,'-');
 const formatSlug=meta.formatKey.toLowerCase().replace(/_/g,'-');
 const themeSlug=String(options.theme||meta.previewTheme||'sunrise').toLowerCase().replace(/[^a-z0-9]+/g,'-');
 const editable=Boolean(options.editable);
 const hasPreviewValue=(field)=>Object.prototype.hasOwnProperty.call(options,field);
 const previewValue=(field,fallback='')=>{
  if(hasPreviewValue(field))return String(options[field]??'').trim();
  return String(fallback||'').trim();
 };
 const brand=previewValue('brandName',meta.brandName);
 const sponsor=previewValue('sponsorLabel',meta.sponsorLabel);
 const headline=previewValue('headline','');
 const secondary=previewValue('secondaryTitle','');
 const description=previewValue('description','');
 const cta=previewValue('ctaLabel','');
 const imageOnly=Boolean(meta.imageOnly);
 const imageUrl=String(options.imageUrl||'').trim();
 const assetMode=normalizeCampaignAssetMode(options.assetMode||previewPrefs.asset_mode);
 const cardStyle=String(options.cardStyle||meta.cardStyle||previewPrefs.card_style||'').trim().toLowerCase();
 const assetKind=String(assetMode==='TEXT_ONLY'?'TEXT_ONLY':(options.assetKind||meta.mediaType||detectCreativeAssetKindFromUrl(imageUrl))).trim().toUpperCase();
 const isVideoAsset=assetKind==='VIDEO';
 const showMedia=assetMode!=='TEXT_ONLY'&&(Boolean(imageUrl)||editable);
 const searchTemplate=assetMode==='TEXT_ONLY'||cardStyle.includes('search');
  const actualWidth=baseDimensions.width;
  const actualHeight=baseDimensions.height;
  const imageWidthPx=blockMetrics.imageWidth;
  const imageHeightPx=blockMetrics.imageHeight;
  const textWidthPx=blockMetrics.textWidth;
  const textHeightPx=blockMetrics.textHeight;
  const canvasWidth=actualWidth;
  const canvasHeight=actualHeight;
  const minReadableWidth=meta.formatKey==='MULTIPLEX'?320:260;
  const minReadableHeight=meta.formatKey==='MULTIPLEX'?240:210;
  const readabilityScale=Math.max(1,minReadableWidth/Math.max(canvasWidth,1),minReadableHeight/Math.max(canvasHeight,1));
  const previewWidth=Math.round(canvasWidth*readabilityScale);
  const previewHeight=Math.round(canvasHeight*readabilityScale);
  const displayImageWidthPx=Math.max(1,Math.round(imageWidthPx*readabilityScale));
  const displayImageHeightPx=Math.max(1,Math.round(imageHeightPx*readabilityScale));
  const displayTextWidthPx=Math.max(1,Math.round(textWidthPx*readabilityScale));
  const displayTextHeightPx=Math.max(1,Math.round(textHeightPx*readabilityScale));
  const displayContentGapPx=Math.max(6,Math.round((blockMetrics.gap||12)*readabilityScale));
  const compactChromeClass=previewHeight<=240||previewWidth<=420?' chrome-compact':'';
 const previewTargets=CUSTOM_PREVIEW_TARGETS[meta.formatKey]||CUSTOM_PREVIEW_TARGETS.DISPLAY;
 const compactScale=Math.min(1,previewTargets.editorWidth/previewWidth,previewTargets.editorHeight/previewHeight);
 const launchpadScale=Math.min(1,previewTargets.launchWidth/previewWidth,previewTargets.launchHeight/previewHeight);
 const textSlug=resolvedTextPosition.toLowerCase();
 const widthSlug=meta.contentWidth.toLowerCase();
 const fitSlug=resolvedMediaFit.toLowerCase();
 const imageShapeSlug=resolvedImageShape.toLowerCase();
 const imageToneSlug=resolvedImageTone.toLowerCase();
 const imageFrameSlug=resolvedImageFrame.toLowerCase();
 const textAlignSlug=resolvedTextAlign.toLowerCase();
 const headlineScaleSlug=resolvedHeadlineScale.toLowerCase();
 const bodyStyleSlug=resolvedBodyStyle.toLowerCase();
 const ctaStyleSlug=resolvedCtaStyle.toLowerCase();
 const mediaAsset=imageUrl
  ?isVideoAsset
   ?`<div class="custom-ad-preview-video-frame" data-preview-video-frame-url="${esc(imageUrl)}"></div>`
   :`<img src="${esc(imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" class="custom-ad-preview-media-image" data-preview-image-url="${esc(imageUrl)}">`
  :'';
 const editableText=(field,singleLine=true)=>editable?` contenteditable="true" spellcheck="true" data-preview-edit="${esc(field)}" data-preview-singleline="${singleLine?'1':'0'}"`:'';
 const editableClass=editable?' is-editable':'';
 const mediaActions=editable?`<div class="custom-ad-preview-media-actions"><button type="button" class="custom-ad-preview-media-btn" data-preview-action="focus-image-url">Asset URL</button><button type="button" class="custom-ad-preview-media-btn" data-preview-action="upload-image">Upload Asset</button></div>`:'';
 const emptyMediaNote=editable&&!imageUrl&&assetMode!=='TEXT_ONLY'?`<div class="custom-ad-preview-media-note">Add an image, GIF, or video URL, or upload a creative asset.</div>`:'';
 const feedContextTop=meta.formatKey==='IN_FEED'
  ?`<div class="custom-ad-preview-feed-shell"><div class="custom-ad-preview-feed-row">Editorial card</div><div class="custom-ad-preview-feed-row is-muted">Story block</div></div>`
  :'';
 const feedContextBottom=meta.formatKey==='IN_FEED'
  ?`<div class="custom-ad-preview-feed-shell custom-ad-preview-feed-shell-bottom"><div class="custom-ad-preview-feed-row is-muted">More content</div></div>`
  :'';
 const multiplexTiles=meta.formatKey==='MULTIPLEX'
  ?`<div class="custom-ad-preview-multiplex-shell"><div class="custom-ad-preview-multiplex-title">Shared recommendation grid</div><div class="custom-ad-preview-multiplex-grid">${Array.from({length:6}).map((_,index)=>`<div class="custom-ad-preview-multiplex-tile${index===0?' lead':''}">${index===0?esc(brand):`Ad ${index+1}`}</div>`).join('')}</div></div>`
  :'';
 const sponsorText=String(sponsor||'').trim();
 const brandText=String(brand||'').trim();
 const headlineText=String(headline||'').trim();
 const secondaryText=String(secondary||'').trim();
 const descriptionText=String(description||'').trim();
 const ctaText=String(cta||'').trim();
 const displayUrl=searchTemplate?formatPreviewDisplayUrl(options.targetUrl||previewPrefs.target_url||''):'';
 const sponsorMarkup=(searchTemplate||sponsorText)?`<span class="custom-ad-preview-sponsor"${editableText('sponsor')}>${esc(searchTemplate?(sponsorText||'Sponsored'):sponsorText)}</span>`:'';
 const displayUrlMarkup=searchTemplate&&displayUrl?`<span class="custom-ad-preview-display-url">${esc(displayUrl)}</span>`:'';
 const brandMarkup=brandText?`<p class="custom-ad-preview-brand"${editableText('brand')}>${esc(brandText)}</p>`:'';
 const headlineMarkup=headlineText?`<h5${editableText('headline')}>${esc(headlineText)}</h5>`:'';
 const secondaryMarkup=secondaryText?`<p class="custom-ad-preview-secondary"${editableText('secondary')}>${formatPreviewMultilineHtml(secondaryText)}</p>`:'';
 const inlineCtaMarkup=searchTemplate&&ctaText?`<span class="custom-ad-preview-inline-cta"${editableText('cta')}>${esc(ctaText)}</span>`:'';
 const descriptionMarkup=descriptionText?`<p class="custom-ad-preview-description${inlineCtaMarkup?' has-inline-cta':''}"${editableText('description',false)}>${formatPreviewMultilineHtml(descriptionText)}${inlineCtaMarkup?` ${inlineCtaMarkup}`:''}</p>`:(inlineCtaMarkup?`<p class="custom-ad-preview-description is-inline-only">${inlineCtaMarkup}</p>`:'');
 const ctaMarkup=ctaText?`<span class="custom-ad-preview-cta"${editableText('cta')}>${esc(ctaText)}</span>`:'';
 const footerMarkup=!searchTemplate&&ctaMarkup?`<div class="custom-ad-preview-footer">${ctaMarkup}</div>`:'';
 const bodyMarkup=(brandMarkup||headlineMarkup||secondaryMarkup||descriptionMarkup||multiplexTiles||footerMarkup)?`<div class="custom-ad-preview-body">${brandMarkup}${headlineMarkup}${secondaryMarkup}${descriptionMarkup}${multiplexTiles}${footerMarkup}</div>`:'';
 const toplineMarkup=(sponsorMarkup||displayUrlMarkup)?`<div class="custom-ad-preview-topline${searchTemplate?' custom-ad-preview-search-topline':''}">${sponsorMarkup}${displayUrlMarkup}</div>`:'';
 const templateSlug=searchTemplate?'search':'standard';
 return `<article class="custom-ad-preview-card${editableClass}${compactChromeClass} layout-${esc(layoutSlug)} text-${esc(textSlug)} width-${esc(widthSlug)} media-${esc(fitSlug)} theme-${esc(themeSlug)} format-${esc(formatSlug)} image-shape-${esc(imageShapeSlug)} image-tone-${esc(imageToneSlug)} image-frame-${esc(imageFrameSlug)} text-align-${esc(textAlignSlug)} headline-scale-${esc(headlineScaleSlug)} body-style-${esc(bodyStyleSlug)} cta-style-${esc(ctaStyleSlug)} asset-${esc(assetKind.toLowerCase())} template-${esc(templateSlug)}" style="--preview-width:${esc(previewWidth)};--preview-height:${esc(previewHeight)};--preview-media-height:${esc(displayImageHeightPx)}px;--preview-image-width:${esc(displayImageWidthPx)};--preview-image-height:${esc(displayImageHeightPx)};--preview-text-width:${esc(displayTextWidthPx)};--preview-text-height:${esc(displayTextHeightPx)};--preview-content-gap:${esc(displayContentGapPx)}px;--preview-compact-scale:${esc(compactScale.toFixed(3))};--preview-launchpad-scale:${esc(launchpadScale.toFixed(3))}">${toplineMarkup}${feedContextTop}${showMedia?`<div class="custom-ad-preview-media${imageUrl?' has-image':' is-empty'}${isVideoAsset?' is-video':''}"${editable?' data-preview-action="focus-image-url" tabindex="0" role="button" aria-label="Edit creative asset"':''}>${mediaAsset}${emptyMediaNote}${mediaActions}</div>`:''}${bodyMarkup}${feedContextBottom}</article>`;
}
function buildWebsiteDeliveryCategoryOptions(platform,currentValue){
 const categories=categoriesForPlatform(platform);
 const normalized=String(currentValue||categories[0]||'GENERAL').toUpperCase();
 return categories.map((category)=>`<option value="${esc(category)}"${normalized===String(category).toUpperCase()?' selected':''}>${esc(toCategoryLabel(category))}</option>`).join('');
}
function inferWebsiteDeliverySize(platform,placementRaw,displayPreferences){
 return customAdExperienceMeta({platform,placement:placementRaw,display_preferences:displayPreferences}).size;
}
function updateWebsiteDeliveryAutoSizeHint(form){
 if(!(form instanceof HTMLFormElement))return;
 const summaryBox=form.querySelector('[data-role="website-selection-summary"]');
 const chooseFormats=()=>Array.from(form.querySelectorAll('input[name="selected_ad_formats"]'))
  .filter((input)=>input instanceof HTMLInputElement&&input.checked)
  .map((input)=>normalizeCustomAdFormat(input.value));
 const refresh=()=>{
  if(!(summaryBox instanceof HTMLElement))return;
  const selectedFormats=[...new Set(chooseFormats())];
  if(!selectedFormats.length){
   summaryBox.innerHTML=DOMPurify.sanitize('<p><strong>No ad type selected</strong></p><p class="muted">Choose the ad types this website should be allowed to show. Unselected live types will be removed from the active workspace after save.</p>');
   return;
  }
  summaryBox.innerHTML=DOMPurify.sanitize(`<p><strong>${selectedFormats.length} ad type${selectedFormats.length===1?'':'s'} selected</strong></p><p class="muted">${selectedFormats.map((formatKey)=>esc(customAdFormatConfig(formatKey).label)).join(' | ')}</p>`);
 };
 if(form.dataset.builderBound!=='1'){
  form.addEventListener('change',refresh);
  form.dataset.builderBound='1';
 }
 refresh();
}
function inferCampaignAdSize(platform,creativeMode,formatKey='DISPLAY',layoutKey=''){
 void creativeMode;
 return customAdExperienceMeta({platform,placement:customAdSelectionToken(formatKey,layoutKey||customAdFormatConfig(formatKey).defaultLayout,'RECOMMENDED')}).size;
}
function buildWebsiteDefaultAdSelection(formatKey,platform='WEB'){
 const normalizedFormat=normalizeCustomAdFormat(formatKey);
 const normalizedPlatform=normalizePlatform(platform||'WEB');
 const format=customAdFormatConfig(normalizedFormat);
 const layout=customAdLayoutConfig(normalizedFormat,format.defaultLayout);
 const builderMode='RECOMMENDED';
 const selectionToken=customAdSelectionToken(normalizedFormat,layout.key,builderMode);
 const displayPreferences={
  selection_key:`${normalizedFormat.toLowerCase()}-${layout.key.toLowerCase()}-${normalizedPlatform.toLowerCase()}`,
  ad_format:normalizedFormat,
  builder_mode:builderMode,
  layout:layout.key,
  allow_platform_recommendations:true,
  recommended_group:`${normalizedPlatform.toLowerCase()}_${normalizedFormat.toLowerCase()}_${builderMode.toLowerCase()}`,
  placement_hint:format.recommendedPlacement,
 };
 return {
  formatKey:normalizedFormat,
  layoutKey:layout.key,
  platform:normalizedPlatform,
  selectionToken,
  displayPreferences,
  size:inferWebsiteDeliverySize(normalizedPlatform,selectionToken,displayPreferences),
 };
}
function renderWebsiteDeliveryControls(w){
 if(!canConfigureWebsiteDelivery(w)&&!Boolean(w?.is_archived))return '';
 const websiteId=String(w?.id||'').trim();
 if(!websiteId)return '';
 const adUnits=websiteDeliveryRulesFor(websiteId,{includeArchived:true});
 const finalApproved=isWebsiteFinalApprovedForDelivery(w);
 const formatOrder=['DISPLAY','IN_FEED','MULTIPLEX'];
 const activeFormatKeys=[...new Set(adUnits.filter((unit)=>!Boolean(unit?.is_archived)).map((unit)=>customAdExperienceMeta(unit).formatKey).filter((key)=>formatOrder.includes(key)))];
  const renderFormatBadges=(formatKeys,statusClass)=>formatKeys
   .filter((key)=>CUSTOM_AD_LIBRARY[key])
   .map((key)=>`<span class="mini-check ${statusClass}">${esc(customAdFormatConfig(key).label)}</span>`)
   .join('');
 const selectionState=`<div class="website-selection-state mt-1">${activeFormatKeys.length?`<div class="action-row"><span class="summary-pill ok">Live Ad Types ${activeFormatKeys.length}</span>${renderFormatBadges(activeFormatKeys,'ok')}</div>`:`<div class="action-row"><span class="summary-pill missing">No Live Ad Types</span></div>`}</div>`;
 if(Boolean(w?.is_archived)){
  return '';
 }
 return `<div class="website-delivery-box">
  <h4>Ad Type Controls (${finalApproved?'Live':'Configure Before Final Verify'})</h4>
  <p class="muted">${finalApproved?'This website is live. Select only the ad types that should appear on the site. ZynClick applies the recommended safe layout automatically.':'Select the ad types this website should be approved for before running Final Verify. The universal install code stays the same and no new script is generated.'}</p>
  ${selectionState}
  <form class="form-stack mt-1 website-custom-ad-form" data-role="website-delivery-form" data-website-id="${esc(websiteId)}">
   <input type="hidden" name="website_id" value="${esc(websiteId)}">
   <div data-role="website-selection-summary" class="website-selection-summary"></div>
   <div class="website-ad-format-grid" role="group" aria-label="Website ad types">
    ${formatOrder.map((key)=>{const config=customAdFormatConfig(key);const checked=activeFormatKeys.includes(key);return `<label class="website-ad-format-option"><input type="checkbox" name="selected_ad_formats" value="${esc(key)}"${checked?' checked':''}><span class="website-ad-format-card"><strong>${esc(config.label)}</strong><small>${checked?'Currently enabled':'Save to enable this type'}</small><p>${esc(config.summary)}</p></span></label>`;}).join('')}
   </div>
   <p class="muted mt-1">Default layout, density, refresh timing, and safe placement rules are handled automatically. Unselected live ad types will be removed from the active workspace after save.</p>
   <button class="btn btn-dark" type="submit">Save Ad Type Selection</button>
  </form>
 </div>`;
}
function formatWebsiteConnectionStatus(w){
 const deliveryRulesCount=websiteDeliveryRulesFor(w?.id).length;
 const rows=[
  ['1. Domain ownership',Boolean(w?.domain_verified),w?.verification_method?`Method: ${w.verification_method}`:'Use Auto Verify or Manual Verify'],
  ['2. Sitemap URL',Boolean(w?.sitemap_url),w?.sitemap_url||'Add sitemap URL'],
  ['3. Ad type selection',deliveryRulesCount>0,deliveryRulesCount>0?`${deliveryRulesCount} active ad type selection(s) saved`:'Save at least one active ad type before Final Verify'],
  ['4. Policy pages scan',Boolean(w?.sitemap_policy_verified),w?.sitemap_policy_note||'Run Final Verify to scan required policy pages'],
  ['5. Install code detection',Boolean(w?.integration_snippet_verified),w?.integration_code?`Publisher Site Code: ${w.integration_code}`:'Install code not detected yet'],
  ['6. Final approval',Boolean(w?.verified_at)&&String(w?.status||'').toUpperCase()==='APPROVED',w?.auto_verification_note||'Pending final verification'],
 ];
 return `Connection Status\n${rows.map(([label,ok,note])=>`- ${label}: ${ok?'CONNECTED':'NOT CONNECTED'} (${note})`).join('\n')}\n\nNext action: ${websiteNextStep(w)}`;
}
function formatWebsiteDeliveryDiagnostics(diag){
 if(!diag||typeof diag!=='object')return '';
 const website=diag?.website||{};
 const summary=diag?.summary||{};
 const blockers=Array.isArray(diag?.blockers)?diag.blockers.filter(Boolean):[];
 const nextSteps=Array.isArray(diag?.next_steps)?diag.next_steps.filter(Boolean):[];
 const platformCoverage=Array.isArray(summary?.platform_coverage)
  ?summary.platform_coverage.map((row)=>{
   const platform=String(row?.platform||'WEB').toUpperCase();
   const activeRules=Number(row?.active_rules||0);
   const matchedCampaigns=Number(row?.matched_campaigns||0);
   return `${platform}: rules=${activeRules}, campaigns=${matchedCampaigns}`;
  }).join(' | ')
  :'';
 const lines=[
  'Delivery Diagnostics',
  `- Domain: ${website?.domain||'-'}`,
  `- Status: ${String(website?.status||'-').toUpperCase()}${website?.verified_at?' (Verified)':' (Not Verified)'}`,
  `- Integration Code: ${website?.integration_code?'CONNECTED':'MISSING'}`,
  `- Active Ad Type Selections: ${Number(summary?.active_rules||0)}`,
  `- Active Campaign Pool: ${Number(summary?.active_campaign_pool||0)}`,
  `- Impressions (last 60m): ${Number(summary?.impressions_last_60m||0)}`,
 ];
 if(platformCoverage)lines.push(`- Platform Coverage: ${platformCoverage}`);
 if(blockers.length){
  lines.push('',`Current blockers (${blockers.length}):`);
  blockers.forEach((reason)=>lines.push(`- ${reason}`));
 }
 if(nextSteps.length){
  lines.push('', 'Recommended next steps:');
  nextSteps.forEach((step)=>lines.push(`- ${step}`));
 }
 if(!blockers.length){
  lines.push('', 'No hard blocker detected. Ads should start shortly after cache refresh and traffic validation.');
 }
 return lines.join('\n');
}
function formatVerificationHelp(info,method){
 void info;
 if(method==='AD_CODE_SNIPPET'){
  return 'Manual Verify: Ad Code Snippet\n\nFollow the setup guide and place the verification snippet once on your live homepage. Then run Manual Verify again.';
 }
 if(method==='ADS_TXT'){
  return 'Manual Verify: Ads.txt\n\nUpdate your ads.txt as instructed in setup and publish it on your live domain root, then run Manual Verify again.';
 }
 if(method==='META_TAG'){
  return 'Manual Verify: Meta Tag\n\nAdd the verification meta tag inside your homepage <head>, publish, then run Manual Verify again.';
 }
 if(method==='DNS_TXT'){
  return 'Manual Verify: DNS TXT\n\nAdd the required DNS TXT record in your domain panel, wait for propagation, then run Manual Verify again.';
 }
 if(method==='HTML_FILE'){
  return 'Manual Verify: HTML File\n\nUpload the provided verification file to your website root and run Manual Verify again.';
 }
 return 'Auto Verify\n\nThis checks domain ownership and basic connectivity automatically. Run Final Verify after installation and policy readiness.';
}
function formatFinalVerificationResult(result){
 const sitemap=result?.sitemap_policy||{};
 const approvalLabel=result?.approved?'Connected (APPROVED)':result?.submitted_for_admin_approval?'Pending admin approval':'Not Connected (PENDING)';
 const requestedDailyAds=Math.max(0,Number(result?.requested_daily_ads||0));
 const requestedVolumeLabel=requestedDailyAds>WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT?'Unlimited request (admin review required)':requestedDailyAds>0?`${requestedDailyAds.toLocaleString()} / day`:'Not submitted';
 const websiteId=String(result?.website?.id||'').trim();
 const deliveryRulesCount=websiteId?websiteDeliveryRulesFor(websiteId).length:0;
 const checklist=[
  `1. Domain: ${result?.website?.domain_verified?'Connected':'Not Connected'}`,
  `2. Ad type selection: ${deliveryRulesCount>0?`Connected (${deliveryRulesCount} configured)`:'Not Connected (configure at least one active ad type)'}`,
  `3. Sitemap policy: ${sitemap?.verified?'Connected':'Not Connected'} (${sitemap?.note||'No note'})`,
  `4. Install script: ${result?.integration_snippet_detected?'Connected':'Not Connected'}`,
  `5. Final approval: ${approvalLabel}`,
  `6. Requested volume: ${requestedVolumeLabel}`,
 ];
 if(result?.note)checklist.push(`Note: ${result.note}`);
 if(Array.isArray(sitemap?.checked_urls)&&sitemap.checked_urls.length){
  checklist.push(`Checked policy URLs:\n- ${sitemap.checked_urls.join('\n- ')}`);
 }
 return checklist.join('\n');
}
function websitePrimaryAction(w){
 if(Boolean(w?.is_archived))return {action:'deleted-workspace',label:'Deleted From Active Workspace'};
 const status=String(w?.status||'').toUpperCase();
 if(!w?.domain_verified)return {action:'auto-verify-domain',label:'Run Next Step: Verify Domain'};
 if(!w?.sitemap_url)return {action:'update-sitemap',label:'Run Next Step: Add Sitemap'};
 if(!w?.integration_snippet_verified)return {action:'show-integration',label:'Run Next Step: Install Code'};
 if(isAwaitingAdminApproval(w))return {action:'awaiting-admin',label:'Awaiting Admin Approval'};
 if(!w?.sitemap_policy_verified||status!=='APPROVED'||!w?.verified_at)return {action:'final-verify',label:'Run Next Step: Final Verify'};
 return {action:'show-integration',label:'View Live Integration'};
}
function resolveWebsiteRequestedDailyAds(current,requestUnlimited=false){
 if(requestUnlimited)return WEBSITE_UNLIMITED_DAILY_ADS_LIMIT;
 const existing=Math.max(0,Math.floor(Number(current?.requested_daily_ads||0)||0));
 if(existing>0)return Math.min(existing,WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT);
 return WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT;
}
function renderWebsiteActions(w){
  const primary=websitePrimaryAction(w);
  const progress=websiteProgressState(w);
  const isAwaitingAdmin=primary.action==='awaiting-admin';
  const isArchived=Boolean(w?.is_archived);
  const primaryDisabled=isAwaitingAdmin||isArchived;
  const deleteLabel='Delete';
  return `<div class="action-column website-actions">
  <button class="btn btn-dark" type="button" data-action="${esc(primary.action)}" data-id="${esc(w.id)}" ${primaryDisabled?'disabled':''}>${esc(primary.label)}</button>
  <div class="action-row">
   <button class="btn btn-light" type="button" data-action="verify-domain" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>2. Manual Verify</button>
   <button class="btn btn-light" type="button" data-action="show-integration" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>3. Install Code</button>
   <button class="btn btn-light" type="button" data-action="final-verify" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>4. Final Verify</button>
  </div>
  <details class="action-dropdown">
   <summary>More Actions</summary>
   <div class="action-row action-row-compact">
    <button class="btn btn-light" type="button" data-action="auto-verify-domain" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>1. Auto Verify</button>
   <button class="btn btn-light" type="button" data-action="copy-integration" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>Copy Install Code</button>
   <button class="btn btn-light" type="button" data-action="update-sitemap" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>Update Sitemap</button>
    <button class="btn btn-light" type="button" data-action="request-unlimited" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>Request Unlimited</button>
   <button class="btn btn-light" type="button" data-action="edit-website" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>Edit</button>
   <button class="btn btn-light danger-outline" type="button" data-action="delete-website" data-id="${esc(w.id)}" ${isArchived?'disabled':''}>${esc(deleteLabel)}</button>
   </div>
  </details>
  <p class="muted action-note">Next: ${esc(websiteNextStep(w))} | Progress ${progress.completed}/${progress.total}</p>
 </div>`;
}
function renderOnboardingSummary(){
 const box=document.getElementById('onboardingSummary');
 if(!box)return;
 const visibleSites=state.websites.filter((w)=>!w?.is_archived);
 if(!visibleSites.length){
  box.innerHTML=DOMPurify.sanitize('<p>No website registered yet. Start from "Register Website".</p>');
  return;
 }
 const total=visibleSites.length;
 const domainOk=visibleSites.filter((w)=>Boolean(w.domain_verified)).length;
 const sitemapOk=visibleSites.filter((w)=>Boolean(w.sitemap_url)).length;
 const deliveryRulesOk=visibleSites.filter((w)=>websiteDeliveryRulesFor(w?.id).length>0).length;
 const policyOk=visibleSites.filter((w)=>Boolean(w.sitemap_policy_verified)).length;
 const scriptOk=visibleSites.filter((w)=>Boolean(w.integration_snippet_verified)).length;
 const finalOk=visibleSites.filter((w)=>Boolean(w.verified_at)&&String(w.status||'').toUpperCase()==='APPROVED').length;
 const pending=visibleSites.find((w)=>!(Boolean(w.verified_at)&&String(w.status||'').toUpperCase()==='APPROVED'));
  box.innerHTML=[
  `<p>Websites: ${visibleSites.length} active | Fully approved: ${finalOk}</p>`,
  '<div class="summary-status-row">',
  `<span class="summary-pill ${domainOk===total?'ok':'missing'}">Domain ${domainOk}/${total}</span>`,
  `<span class="summary-pill ${sitemapOk===total?'ok':'missing'}">Sitemap ${sitemapOk}/${total}</span>`,
  `<span class="summary-pill ${deliveryRulesOk===total?'ok':'missing'}">Ad Types ${deliveryRulesOk}/${total}</span>`,
  `<span class="summary-pill ${policyOk===total?'ok':'missing'}">Policy ${policyOk}/${total}</span>`,
  `<span class="summary-pill ${scriptOk===total?'ok':'missing'}">Install Script ${scriptOk}/${total}</span>`,
  `<span class="summary-pill ${finalOk===total?'ok':'missing'}">Final Verify ${finalOk}/${total}</span>`,
  '</div>',
  pending?`<p>Next focus: <strong>${esc(pending.domain||pending.website_url||'selected site')}</strong> - complete the missing checklist steps.</p>`:'<p>All active websites are fully connected and verified.</p>',
 ].join('');
}
function renderWebsites(){
  const body=document.getElementById('websitesTableBody');
  if(!body)return;
  const visibleSites=state.websites.filter((w)=>!w?.is_archived);
  if(!visibleSites.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="8" class="empty">No active websites registered yet.</td></tr>');renderOnboardingSummary();annotateResponsiveTables();return;}
  body.innerHTML=visibleSites.map((w)=>{
   const archived=Boolean(w?.is_archived);
   const verificationLabel=w.domain_verified?`Connected (${w.verification_method||'MANUAL'})`:(w.verification_method?`Not Connected (${w.verification_method})`:'Not Connected');
   const verification=connectionBadge(verificationLabel,Boolean(w.domain_verified));
   const code=w.integration_code?`<code>${esc(w.integration_code)}</code>`:'-';
   const controlsRow=renderWebsiteDeliveryControls(w);
 const statusCell=archived?`${pill('ARCHIVED')}<div class="subtle">Retained until ${esc(formatDate(w?.retention_until||w?.archived_at||w?.updated_at||w?.created_at))}</div>`:pill(w.status);
 const mainRow=`<tr class="${archived?'archived-row':''}"><td>${esc(w.domain||w.website_url)}</td><td>${w.sitemap_url?`<a href="${esc(w.sitemap_url)}" target="_blank" rel="noopener">Sitemap</a>`:'Not Connected'}</td><td>${verification}</td><td>${renderWebsiteChecklistCell(w)}</td><td>${code}</td><td>${statusCell}</td><td>${esc(formatDate(w.verified_at||w.final_verification_checked_at||w.auto_verification_checked_at||w.created_at))}</td><td>${renderWebsiteActions(w)}</td></tr>`;
  if(!controlsRow)return mainRow;
  return `${mainRow}<tr class="website-delivery-row"><td colspan="8">${controlsRow}</td></tr>`;
 }).join('');
 Array.from(body.querySelectorAll('form[data-role="website-delivery-form"]')).forEach((form)=>updateWebsiteDeliveryAutoSizeHint(form));
 renderOnboardingSummary();
 annotateResponsiveTables();
}

function bindAdUnitInventorySection(){
 const form=document.getElementById('createAdUnitForm');
 const platformSelect=document.getElementById('adUnitPlatform');
 const categorySelect=document.getElementById('adUnitCategory');
 const deliveryModeSelect=document.getElementById('adUnitDeliveryMode');
 const activeFromInput=document.getElementById('adUnitActiveFrom');
 const activeUntilInput=document.getElementById('adUnitActiveUntil');
 const platformFilter=document.getElementById('adUnitPlatformFilter');
 const categoryFilter=document.getElementById('adUnitCategoryFilter');
 const syncCreateCategories=()=>populateCategorySelect(categorySelect,platformSelect?.value||'WEB',false);
 const syncFilterCategories=()=>{if(!categoryFilter)return;const p=String(platformFilter?.value||'ALL');if(p==='ALL'){const prev=String(categoryFilter.value||'ALL');const opts=['ALL',...allCategories()].map(x=>`<option value="${esc(x)}">${esc(x==='ALL'?'All':toCategoryLabel(x))}</option>`).join('');categoryFilter.innerHTML=DOMPurify.sanitize(opts);if(Array.from(categoryFilter.options).some(o=>o.value===prev))categoryFilter.value=prev;return;}populateCategorySelect(categoryFilter,p,true);};
 const syncAdUnitSchedule=()=>{const mode=String(deliveryModeSelect?.value||'IMMEDIATE').toUpperCase();if(!(activeFromInput instanceof HTMLInputElement)||!(activeUntilInput instanceof HTMLInputElement))return;if(mode==='SCHEDULED'){activeFromInput.required=true;activeFromInput.placeholder='Required for scheduled mode';activeUntilInput.placeholder='Optional end date/time';}else{activeFromInput.required=false;activeFromInput.value='';activeUntilInput.value='';activeFromInput.placeholder='Not required for immediate mode';activeUntilInput.placeholder='Not required for immediate mode';}};

 syncCreateCategories();
 syncFilterCategories();
 syncAdUnitSchedule();

 platformSelect?.addEventListener('change',syncCreateCategories);
 deliveryModeSelect?.addEventListener('change',syncAdUnitSchedule);
 platformFilter?.addEventListener('change',()=>{syncFilterCategories();renderAdUnits();});
 categoryFilter?.addEventListener('change',renderAdUnits);
 document.getElementById('adUnitStatusFilter')?.addEventListener('change',renderAdUnits);

 form?.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);
  if(!formEl)return;
 const v=formToObject(formEl);
 if(!isChecked(v.accept_ad_policy))return toast('Ad policy agreement required.');
  try{
   let websitesForGate=Array.isArray(state.websites)?state.websites:[];
   if(!websitesForGate.length){
    try{
     await loadWebsites();
     websitesForGate=Array.isArray(state.websites)?state.websites:[];
    }catch{}
   }
   const setupReadyWebsite=websitesForGate.find((w)=>Boolean(w?.domain_verified)&&Boolean(String(w?.integration_code||'').trim())&&String(w?.status||'').toUpperCase()!=='BANNED');
   if(!setupReadyWebsite){
    throw new Error('Complete domain verification first. Ad type controls need a verified domain with generated site code.');
   }
   const adsPerPageRaw=Number(v.ads_per_page||1);
   const adsPerPage=Number.isFinite(adsPerPageRaw)?Math.min(10,Math.max(1,Math.floor(adsPerPageRaw))):1;
   const creativePreference=String(v.creative_preference||'BOTH').toUpperCase();
   if(!['BOTH','IMAGE_ONLY','IMAGE_WITH_LINK'].includes(creativePreference))throw new Error('Invalid creative preference.');
   const deliveryMode=String(v.delivery_mode||'IMMEDIATE').toUpperCase();
   const refreshIntervalRaw=Number(v.refresh_interval_seconds||0);
   const refreshInterval=Number.isFinite(refreshIntervalRaw)?Math.max(0,Math.min(86400,Math.floor(refreshIntervalRaw))):0;
   const activeFromRaw=String(v.active_from||'').trim();
   const activeUntilRaw=String(v.active_until||'').trim();
   const activeFrom=activeFromRaw?new Date(activeFromRaw):null;
   const activeUntil=activeUntilRaw?new Date(activeUntilRaw):null;
   if(deliveryMode==='SCHEDULED'&&(!activeFrom||Number.isNaN(activeFrom.getTime())))throw new Error('Active From is required for Scheduled mode.');
   if(activeFrom&&Number.isNaN(activeFrom.getTime()))throw new Error('Invalid Active From date/time.');
   if(activeUntil&&Number.isNaN(activeUntil.getTime()))throw new Error('Invalid Active Until date/time.');
   if(activeFrom&&activeUntil&&activeUntil<=activeFrom)throw new Error('Active Until must be greater than Active From.');
   await request('/api/publishers/ad-units',{method:'POST',body:{name:String(v.name||'').trim(),size:String(v.size||'300x250'),platform:normalizePlatform(v.platform||'WEB'),category:String(v.category||'GENERAL'),placement:String(v.placement||'').trim()||undefined,ads_per_page:adsPerPage,creative_preference:creativePreference,delivery_mode:deliveryMode,refresh_interval_seconds:refreshInterval,active_from:activeFrom?activeFrom.toISOString():undefined,active_until:activeUntil?activeUntil.toISOString():undefined,accept_ad_policy:true}});
   safeFormReset(formEl);
   syncCreateCategories();
   syncAdUnitSchedule();
   await loadAdUnits();
   renderAdUnits();
   toast('Ad unit created.');
  }catch(err){
   if(isMissingPublisherProfileError(err)){toast('Register and verify your website from the Websites page before creating ad units.');return;}
   toast(errMsg(err));
  }
 });

 document.getElementById('loadAdUnitsBtn')?.addEventListener('click',async()=>{try{await loadAdUnits();renderAdUnits();}catch(err){if(isMissingPublisherProfileError(err)){state.adUnits=[];renderAdUnits();toast('Register and verify your website first from Websites page.');return;}toast(errMsg(err));}});
 getAdUnitsTableBody()?.addEventListener('click',async(e)=>{const t=e.target;if(!(t instanceof HTMLElement)||t.dataset.action!=='copy-snippet')return;const unit=state.adUnits.find(x=>x.id===t.dataset.id);const code=ensureHttpsSnippet(String(unit?.code_snippet||'').trim());if(!code){toast('Live ad code is not ready yet.');return;}await copyText(code);toast('Live ad code copied.');});

 (async()=>{try{await loadAdUnits();renderAdUnits();}catch(err){if(isMissingPublisherProfileError(err)){state.adUnits=[];renderAdUnits();}else{toast(errMsg(err));}}})();
}

function bindPublisherDashboard(){
 bindCommonLayout();
 const loadDashboardData=async(silent=false)=>{
  try{
   await loadProfile();
  }catch(err){
   if(isMissingPublisherProfileError(err)){
    state.profile=null;
    state.campaigns=[];
    renderProfile();
    resetDashboardCards();
    return;
   }
   if(!silent)toast(errMsg(err));
   return;
  }
  renderProfile();
  const [campaignsResult,earningsResult]=await Promise.allSettled([loadCampaigns(),loadEarnings()]);
  if(campaignsResult.status==='rejected'){
   const err=campaignsResult.reason;
   if(isMissingPublisherProfileError(err)){
    state.campaigns=[];
    setPublisherCampaignCount(0);
   }else if(!silent){
    toast(errMsg(err));
   }
  }
  if(earningsResult.status==='rejected'){
   const err=earningsResult.reason;
   if(isMissingPublisherProfileError(err)){
    resetDashboardCards();
   }else if(!silent){
    toast(errMsg(err));
   }
  }
 };
 loadDashboardData(false).catch(()=>{});
 startPageAutoRefresh(()=>loadDashboardData(true));
}

function bindRtbCredentialControls(){
 const issue=document.getElementById('issueRtbTokenBtn');
 const revoke=document.getElementById('revokeRtbTokensBtn');
 const output=document.getElementById('rtbTokenOutput');
 const hint=document.getElementById('rtbTokenHint');
 if(!issue||!revoke||!output)return;
 issue.addEventListener('click',async()=>{
  issue.disabled=true;
  try{
   const data=extractData(await request('/api/publishers/rtb-token',{method:'POST'}));
   output.value=String(data.token||'');
   if(hint)hint.textContent='Copy this credential to your server secret store. It expires in 30 days.';
  }catch(err){if(hint)hint.textContent=errMsg(err);}
  finally{issue.disabled=false;}
 });
 revoke.addEventListener('click',async()=>{
  if(!confirm('Revoke all RTB credentials and sign out all workspace sessions?'))return;
  revoke.disabled=true;
  try{
   await request('/api/auth/logout-all',{method:'POST'});
   output.value='';clearSession();navigateReplace('login.html');
  }catch(err){if(hint)hint.textContent=errMsg(err);}
  finally{revoke.disabled=false;}
 });
 window.addEventListener('pagehide',()=>{output.value='';});
}

function bindWebsitesPage(){
 bindRtbCredentialControls();
 bindCommonLayout();
 const form=document.getElementById('registerPublisherForm');
 const statusBox=document.getElementById('integrationStatusBox');
 const guideBox=document.getElementById('integrationGuideBox');
 const siteCodeBox=document.getElementById('integrationSiteCodeBox');
 const universalBox=document.getElementById('integrationUniversalBox');
 const policySummaryBox=document.getElementById('integrationPolicySummary');
 const fixedUnitsBox=document.getElementById('integrationFixedUnits');
 const manualVerifyMethodSelect=document.getElementById('manualVerifyMethodSelect');
 const websiteVerificationScanner=document.getElementById('websiteVerificationScanner');
 const websiteVerificationScannerDoneBtn=document.getElementById('websiteVerificationScannerDoneBtn');
 const websiteVerificationScannerTitle=document.getElementById('websiteVerificationScannerTitle');
 const websiteVerificationScannerSubtitle=document.getElementById('websiteVerificationScannerSubtitle');
 const websiteVerificationScannerProgressLabel=document.getElementById('websiteVerificationScannerProgressLabel');
 const websiteVerificationScannerProgressMeta=document.getElementById('websiteVerificationScannerProgressMeta');
 const websiteVerificationScannerProgressFill=document.getElementById('websiteVerificationScannerProgressFill');
 const websiteVerificationScannerItems=document.getElementById('websiteVerificationScannerItems');
 const websiteVerificationScannerMode=document.getElementById('websiteVerificationScannerMode');
 const websiteVerificationScannerConnected=document.getElementById('websiteVerificationScannerConnected');
 const websiteVerificationScannerMissing=document.getElementById('websiteVerificationScannerMissing');
 const websiteVerificationScannerDomain=document.getElementById('websiteVerificationScannerDomain');
 const websiteVerificationScannerStream=document.getElementById('websiteVerificationScannerStream');
 const websiteVerificationScannerConsoleState=document.getElementById('websiteVerificationScannerConsoleState');
 const formModeHint=document.getElementById('websiteFormModeHint');
 const cancelWebsiteEditBtn=document.getElementById('cancelWebsiteEditBtn');
 const submitWebsiteBtn=form?.querySelector('button[type="submit"]');
 const integrationCopyState={siteCode:'',universal:''};
 let websiteVerificationScannerRunning=false;
 let websiteVerificationScannerItemsState=[];
 let editingWebsiteId='';
 const defaultStatus='Connection Status\n- 1. Domain ownership: NOT CONNECTED\n- 2. Sitemap URL: NOT CONNECTED\n- 3. Ad type selection: NOT CONNECTED\n- 4. Policy pages scan: NOT CONNECTED\n- 5. Install code detection: NOT CONNECTED\n- 6. Final approval: NOT CONNECTED\n\nSelect a website row and click "3. Install Code".';
 const setStatus=(text)=>{if(statusBox)statusBox.textContent=text;};
 const setBox=(el,text)=>{if(el)el.textContent=text;};
 const loadWebsiteDiagnostics=async(websiteId)=>{
  const id=String(websiteId||'').trim();
  if(!id)return null;
  try{
   return extractData(await request(`/api/publishers/websites/${encodeURIComponent(id)}/delivery-diagnostics`));
  }catch{
   return null;
  }
 };
 const loadWebsiteIntegrationInfo=async(websiteId)=>{
  const id=String(websiteId||'').trim();
  if(!id)return null;
  try{
   return extractData(await request(`/api/publishers/websites/${encodeURIComponent(id)}/integration`));
  }catch{
   return null;
  }
 };
 const loadWebsiteVerificationInfo=async(websiteId)=>{
  const id=String(websiteId||'').trim();
  if(!id)return null;
  try{
   return extractData(await request(`/api/publishers/websites/${encodeURIComponent(id)}/verification`));
  }catch{
   return null;
  }
 };
 const websiteVerificationMethodLabel=(method)=>{
  const key=String(method||'AUTO').trim().toUpperCase();
  if(key==='AD_CODE_SNIPPET')return 'Ad Code Snippet';
  if(key==='ADS_TXT')return 'Ads.txt';
  if(key==='META_TAG')return 'Meta Tag';
  if(key==='DNS_TXT')return 'DNS TXT';
  if(key==='HTML_FILE')return 'HTML File';
  return 'Auto';
 };
 const setWebsiteVerificationScannerOpen=(open)=>{
  if(!(websiteVerificationScanner instanceof HTMLElement))return;
  websiteVerificationScanner.classList.toggle('hidden',!open);
  websiteVerificationScanner.setAttribute('aria-hidden',open?'false':'true');
  document.body.classList.toggle('website-verification-scan-open',open);
 };
 const resetWebsiteVerificationScanner=()=>{
  websiteVerificationScannerItemsState=[];
  if(websiteVerificationScannerTitle instanceof HTMLElement)websiteVerificationScannerTitle.textContent='Real-time website scan';
  if(websiteVerificationScannerSubtitle instanceof HTMLElement)websiteVerificationScannerSubtitle.textContent='Manual Verify aur Final Verify ke dauran connected aur missing features yahan live dikhte rahenge.';
  if(websiteVerificationScannerProgressLabel instanceof HTMLElement)websiteVerificationScannerProgressLabel.textContent='Preparing verification scan...';
  if(websiteVerificationScannerProgressMeta instanceof HTMLElement)websiteVerificationScannerProgressMeta.textContent='0 / 0 checks completed';
  if(websiteVerificationScannerProgressFill instanceof HTMLElement)websiteVerificationScannerProgressFill.style.width='0%';
  if(websiteVerificationScannerItems instanceof HTMLElement)websiteVerificationScannerItems.innerHTML=DOMPurify.sanitize('');
  if(websiteVerificationScannerMode instanceof HTMLElement)websiteVerificationScannerMode.textContent='Manual Verify';
  if(websiteVerificationScannerConnected instanceof HTMLElement)websiteVerificationScannerConnected.textContent='0';
  if(websiteVerificationScannerMissing instanceof HTMLElement)websiteVerificationScannerMissing.textContent='0';
  if(websiteVerificationScannerDomain instanceof HTMLElement)websiteVerificationScannerDomain.textContent='-';
  if(websiteVerificationScannerStream instanceof HTMLElement)websiteVerificationScannerStream.innerHTML=DOMPurify.sanitize('');
  if(websiteVerificationScannerConsoleState instanceof HTMLElement)websiteVerificationScannerConsoleState.textContent='Waiting';
  if(websiteVerificationScannerDoneBtn instanceof HTMLButtonElement){
   websiteVerificationScannerDoneBtn.disabled=true;
   websiteVerificationScannerDoneBtn.textContent='Done';
  }
 };
 const appendWebsiteVerificationStream=(message)=>{
  if(!(websiteVerificationScannerStream instanceof HTMLElement))return;
  const line=document.createElement('div');
  line.className='website-verification-stream-line';
  line.textContent=String(message||'').trim();
  websiteVerificationScannerStream.prepend(line);
 };
 const setWebsiteVerificationConsoleState=(label)=>{
  if(websiteVerificationScannerConsoleState instanceof HTMLElement)websiteVerificationScannerConsoleState.textContent=String(label||'').trim()||'Waiting';
 };
 const updateWebsiteVerificationScannerSummary=(activeLabel='')=>{
  const items=Array.isArray(websiteVerificationScannerItemsState)?websiteVerificationScannerItemsState:[];
  const total=items.length;
  const completed=items.filter((item)=>item&&['connected','missing'].includes(String(item.status||''))).length;
  const connectedCount=items.filter((item)=>item&&String(item.status||'')==='connected').length;
  const missingCount=items.filter((item)=>item&&String(item.status||'')==='missing').length;
  const progress=total?Math.max(0,Math.min(100,Math.round((completed/total)*100))):0;
  if(websiteVerificationScannerConnected instanceof HTMLElement)websiteVerificationScannerConnected.textContent=String(connectedCount);
  if(websiteVerificationScannerMissing instanceof HTMLElement)websiteVerificationScannerMissing.textContent=String(missingCount);
  if(websiteVerificationScannerProgressMeta instanceof HTMLElement)websiteVerificationScannerProgressMeta.textContent=`${completed} / ${total} checks completed`;
  if(websiteVerificationScannerProgressFill instanceof HTMLElement)websiteVerificationScannerProgressFill.style.width=`${progress}%`;
  if(websiteVerificationScannerProgressLabel instanceof HTMLElement){
   websiteVerificationScannerProgressLabel.textContent=activeLabel||(
    total&&completed>=total
     ?'Verification scan completed. Review connected and missing checks below.'
     :'Running live connection scan...'
   );
  }
 };
 const renderWebsiteVerificationScannerItems=(items)=>{
  websiteVerificationScannerItemsState=Array.isArray(items)?items.map((item)=>({...item,status:'queued'})):[];
  if(!(websiteVerificationScannerItems instanceof HTMLElement)){
   updateWebsiteVerificationScannerSummary();
   return;
  }
  websiteVerificationScannerItems.innerHTML=DOMPurify.sanitize(websiteVerificationScannerItemsState.map((item,index)=>`<article class="website-verification-scan-item" data-scan-index="${index}"><span class="website-verification-scan-dot" aria-hidden="true"></span><div class="website-verification-scan-copy"><strong>${esc(item.label||'Check')}</strong><p>${esc(item.description||'Preparing verification check.')}</p><small>${esc(item.detail||'Queued for live scan')}</small></div><div class="website-verification-scan-state"><span class="website-verification-scan-badge">Queued</span></div></article>`).join(''));
  updateWebsiteVerificationScannerSummary();
 };
 const setWebsiteVerificationScannerItemStatus=(index,status,nextDetail='')=>{
  const item=websiteVerificationScannerItemsState[index];
  if(!item)return;
  item.status=status;
  if(nextDetail)item.detail=String(nextDetail||'').trim();
  if(!(websiteVerificationScannerItems instanceof HTMLElement)){
   updateWebsiteVerificationScannerSummary();
   return;
  }
  const row=websiteVerificationScannerItems.querySelector(`[data-scan-index="${index}"]`);
  if(!(row instanceof HTMLElement)){
   updateWebsiteVerificationScannerSummary();
   return;
  }
  row.classList.remove('is-visible','is-scanning','is-connected','is-missing');
  row.classList.add('is-visible');
  if(status==='scanning')row.classList.add('is-scanning');
  if(status==='connected')row.classList.add('is-connected');
  if(status==='missing')row.classList.add('is-missing');
  const badge=row.querySelector('.website-verification-scan-badge');
  if(badge instanceof HTMLElement){
   badge.classList.remove('is-scanning','is-connected','is-missing');
   if(status==='scanning'){
    badge.classList.add('is-scanning');
    badge.textContent='Scanning';
   }else if(status==='connected'){
    badge.classList.add('is-connected');
    badge.textContent='Connected';
   }else if(status==='missing'){
    badge.classList.add('is-missing');
    badge.textContent='Not Connected';
   }else{
    badge.textContent='Queued';
   }
  }
  const detailNode=row.querySelector('small');
  if(detailNode instanceof HTMLElement)detailNode.textContent=item.detail||'';
  updateWebsiteVerificationScannerSummary(status==='scanning'?`Scanning ${item.label}...`:'');
 };
 const websiteVerificationScanDelay=(ms)=>new Promise((resolve)=>window.setTimeout(resolve,ms));
 const buildWebsiteVerificationScanItems=({website,integrationInfo,diagnostics,actionKind,actionResult,method})=>{
  const deliveryRules=website&&website.id?websiteDeliveryRulesFor(website.id).filter((unit)=>Boolean(unit?.is_active)&&!Boolean(unit?.is_archived)):[];
  const integratedAdUnits=(Array.isArray(integrationInfo?.ad_units)?integrationInfo.ad_units:[]).filter((unit)=>Boolean(unit?.is_active)&&!Boolean(unit?.is_archived));
  const liveFormats=[...new Set((integratedAdUnits.length?integratedAdUnits:deliveryRules).map((unit)=>customAdExperienceMeta(unit).formatLabel).filter(Boolean))];
  const summary=diagnostics?.summary||{};
  const blockers=Array.isArray(diagnostics?.blockers)?diagnostics.blockers.filter(Boolean):[];
  const activeRules=Math.max(0,Number(summary?.active_rules||0));
  const activeCampaignPool=Math.max(0,Number(summary?.active_campaign_pool||0));
  const integrationCode=String(integrationInfo?.integration_code||website?.integration_code||'').trim();
  const domainVerified=Boolean(actionKind==='manual'?(actionResult?.verification?.verified??website?.domain_verified):website?.domain_verified);
  const policyVerified=Boolean(actionKind==='final'?(actionResult?.sitemap_policy?.verified??website?.sitemap_policy_verified):website?.sitemap_policy_verified);
  const installDetected=Boolean(actionKind==='final'?(actionResult?.integration_snippet_detected??website?.integration_snippet_verified):website?.integration_snippet_verified);
  const finalApproved=Boolean(String(website?.status||'').toUpperCase()==='APPROVED'&&website?.verified_at);
  const finalPending=Boolean(actionResult?.submitted_for_admin_approval);
  const methodLabel=websiteVerificationMethodLabel(method);
  return [
   {
    label:'Domain ownership',
    description:'Publisher domain verification and proof match.',
    detail:domainVerified?`Verified using ${methodLabel}.`:(actionResult?.verification?.note||'Ownership proof not confirmed yet.'),
    connected:domainVerified,
   },
   {
    label:'Publisher site code',
    description:'Permanent ZynClick site code is generated and attached.',
    detail:integrationCode?`Connected with code ${integrationCode}.`:'Site code not generated yet.',
    connected:Boolean(integrationCode),
   },
   {
    label:'Sitemap readiness',
    description:'Sitemap URL is present for policy and structure scans.',
    detail:website?.sitemap_url?String(website.sitemap_url):'Sitemap URL missing from website setup.',
    connected:Boolean(website?.sitemap_url),
   },
   {
    label:'Policy pages scan',
    description:'Privacy, terms, cookie, publisher, and compliance pages are reachable.',
    detail:policyVerified?(actionResult?.sitemap_policy?.note||website?.sitemap_policy_note||'Required policy pages responded successfully.'):(actionResult?.sitemap_policy?.note||website?.sitemap_policy_note||'Policy page validation still missing.'),
    connected:policyVerified,
   },
   {
    label:'Install code detection',
    description:'Universal install code is detected on live website pages.',
    detail:installDetected?'Universal install snippet detected on live page response.':'Install snippet not detected yet on live page response.',
    connected:installDetected,
   },
   {
    label:'Live ad type access',
    description:'Website has active display, in-feed, or multiplex delivery access.',
    detail:liveFormats.length?`${liveFormats.join(', ')} enabled.`:'No active ad type selection found yet.',
    connected:liveFormats.length>0,
   },
   {
    label:'Delivery diagnostics',
    description:'Realtime rule and campaign pipeline is ready to serve traffic.',
    detail:activeRules>0||activeCampaignPool>0?`Rules ${activeRules} | Campaign pool ${activeCampaignPool}${blockers.length?` | Blockers ${blockers.length}`:''}`:(blockers[0]||'No active rule or campaign pool detected yet.'),
    connected:activeRules>0||activeCampaignPool>0,
   },
   {
    label:'Final approval',
    description:'Website is fully activated for live serving.',
    detail:finalApproved?'Approved and ready for live serving.':finalPending?'Checks passed and admin review is pending.':(actionResult?.note||website?.auto_verification_note||'Final approval not completed yet.'),
    connected:finalApproved,
   },
  ];
 };
 const runWebsiteVerificationScanner=async({websiteId,actionKind,method='AUTO',requestedDailyAds=0})=>{
  if(websiteVerificationScannerRunning){
   toast('Verification scan already running. Please wait for it to complete.');
   return null;
  }
  const currentWebsite=state.websites.find((item)=>String(item?.id||'').trim()===String(websiteId||'').trim());
  if(!currentWebsite)throw new Error('Website not found. Refresh list and retry.');
  const modeLabel=actionKind==='final'?'Final Verify':'Manual Verify';
  resetWebsiteVerificationScanner();
  if(websiteVerificationScannerTitle instanceof HTMLElement)websiteVerificationScannerTitle.textContent=`${modeLabel} real-time scan`;
  if(websiteVerificationScannerSubtitle instanceof HTMLElement)websiteVerificationScannerSubtitle.textContent=actionKind==='final'?'Live website, policy, install-code, and activation signals are being scanned now.':'Domain ownership, setup readiness, and current connection signals are being scanned now.';
  if(websiteVerificationScannerMode instanceof HTMLElement)websiteVerificationScannerMode.textContent=modeLabel;
  if(websiteVerificationScannerDomain instanceof HTMLElement)websiteVerificationScannerDomain.textContent=String(currentWebsite.domain||currentWebsite.website_url||'-');
  setWebsiteVerificationScannerOpen(true);
  websiteVerificationScannerRunning=true;
  setWebsiteVerificationConsoleState('Starting');
  appendWebsiteVerificationStream(`${modeLabel} started for ${currentWebsite.domain||currentWebsite.website_url||'selected website'}.`);
  let actionResult=null;
  let integrationInfo=null;
  let diagnostics=null;
  try{
   if(actionKind==='manual'){
    const verificationInfo=await loadWebsiteVerificationInfo(websiteId);
    setStatus(formatVerificationHelp(verificationInfo,method));
    appendWebsiteVerificationStream(`Verification method prepared: ${websiteVerificationMethodLabel(method)}.`);
   }else{
    appendWebsiteVerificationStream('Loading integration and delivery readiness before final scan.');
   }
   integrationInfo=await loadWebsiteIntegrationInfo(websiteId);
   diagnostics=await loadWebsiteDiagnostics(websiteId);
   appendWebsiteVerificationStream(actionKind==='manual'?'Running manual domain verification checks.':'Running final verification checks against live website.');
   setWebsiteVerificationConsoleState('Scanning');
   if(actionKind==='manual'){
    actionResult=extractData(await request(`/api/publishers/websites/${encodeURIComponent(websiteId)}/verify`,{method:'POST',body:{method}}));
   }else{
    actionResult=extractData(await request(`/api/publishers/websites/${encodeURIComponent(websiteId)}/final-verify`,{method:'POST',body:{requested_daily_ads:requestedDailyAds}}));
   }
   appendWebsiteVerificationStream('Refreshing website state and diagnostics.');
   await loadWebsites();
   if(actionKind==='final'){
    try{await loadAdUnits();}catch{state.adUnits=Array.isArray(state.adUnits)?state.adUnits:[];}
   }
   renderWebsites();
   const updatedWebsite=state.websites.find((item)=>String(item?.id||'').trim()===String(websiteId||'').trim())||currentWebsite;
   integrationInfo=await loadWebsiteIntegrationInfo(websiteId);
   diagnostics=await loadWebsiteDiagnostics(websiteId);
   if(updatedWebsite)await setWebsiteStatusWithDiagnostics(updatedWebsite,'',{includeDiagnostics:true});
   if(updatedWebsite&&integrationInfo)renderIntegrationCards(updatedWebsite,integrationInfo);
   const items=buildWebsiteVerificationScanItems({website:updatedWebsite,integrationInfo,diagnostics,actionKind,actionResult,method});
   renderWebsiteVerificationScannerItems(items);
   for(let index=0;index<items.length;index+=1){
    const item=items[index];
    setWebsiteVerificationScannerItemStatus(index,'scanning',item.description);
    appendWebsiteVerificationStream(`Scanning ${item.label.toLowerCase()}...`);
    await websiteVerificationScanDelay(180);
    setWebsiteVerificationScannerItemStatus(index,item.connected?'connected':'missing',item.detail);
    appendWebsiteVerificationStream(`${item.label}: ${item.connected?'connected':'not connected'}${item.detail?` | ${item.detail}`:''}`);
    await websiteVerificationScanDelay(110);
   }
   setWebsiteVerificationConsoleState('Complete');
   updateWebsiteVerificationScannerSummary('Verification scan completed. Review connected and missing checks below.');
   if(websiteVerificationScannerDoneBtn instanceof HTMLButtonElement){
    websiteVerificationScannerDoneBtn.disabled=false;
    websiteVerificationScannerDoneBtn.textContent='Done';
   }
   if(actionKind==='manual'){
    toast(actionResult?.verification?.verified?'Domain verified. Run Final Verify to validate sitemap and install code.':'Verification failed or pending. Follow the scanner notes and retry.');
   }else{
    toast(actionResult?.approved?'Final verification successful. Ad serving is active.':actionResult?.submitted_for_admin_approval?'Final checks passed. Request sent to admin for approval.':'Final verification failed. Review the scanner notes and retry.');
    setStatus(formatFinalVerificationResult(actionResult));
   }
   return actionResult;
  }catch(err){
   const message=errMsg(err);
   setWebsiteVerificationConsoleState('Issue found');
   appendWebsiteVerificationStream(`Scan stopped: ${message}`);
   if(websiteVerificationScannerDoneBtn instanceof HTMLButtonElement){
    websiteVerificationScannerDoneBtn.disabled=false;
    websiteVerificationScannerDoneBtn.textContent='Done';
   }
   throw err;
  }finally{
   websiteVerificationScannerRunning=false;
  }
 };
 const setWebsiteStatusWithDiagnostics=async(website,extraNote='',options={})=>{
  if(!website){setStatus(defaultStatus);return;}
  if(website?.is_archived){
   const sections=[
    `Connection Status\n- Website lifecycle: DELETED FROM ACTIVE WORKSPACE\n- Retention lock until: ${formatDate(website?.retention_until||website?.archived_at||website?.updated_at||website?.created_at)}\n- Serving: PAUSED\n\nProtected records remain safe internally until retention cleanup completes.`,
   ];
   if(extraNote)sections.push(extraNote);
   setStatus(sections.join('\n\n'));
   return;
  }
  const baseStatus=formatWebsiteConnectionStatus(website);
  const includeDiagnostics=Boolean(options&&options.includeDiagnostics);
  const diagnostics=includeDiagnostics?formatWebsiteDeliveryDiagnostics(await loadWebsiteDiagnostics(website.id)):'';
  const sections=[baseStatus];
  if(extraNote)sections.push(extraNote);
  if(diagnostics)sections.push(diagnostics);
  setStatus(sections.join('\n\n'));
 };
 const setFormMode=(mode,website)=>{
  const isEdit=mode==='edit';
  if(submitWebsiteBtn)submitWebsiteBtn.textContent=isEdit?'Save Website Changes':'Register Website';
  if(cancelWebsiteEditBtn)cancelWebsiteEditBtn.classList.toggle('hidden-panel',!isEdit);
  if(formModeHint){
   formModeHint.textContent=isEdit&&website
    ?`Editing: ${website.domain||website.website_url}. Save changes to re-run verification workflow.`
    :'New website onboarding mode.';
  }
 };
 const startEditWebsite=(website,mode='full')=>{
  if(!form||!(form instanceof HTMLFormElement)||!website)return;
  editingWebsiteId=String(website.id||'');
  const websiteField=form.querySelector('input[name="website_url"]');
  const sitemapField=form.querySelector('input[name="sitemap_url"]');
  const termsField=form.querySelector('[name="accept_terms"]');
  const dataPolicyField=form.querySelector('[name="accept_data_policy"]');
  if(websiteField instanceof HTMLInputElement)websiteField.value=website.website_url||website.domain||'';
  if(sitemapField instanceof HTMLInputElement){
   sitemapField.value=website.sitemap_url||'';
   sitemapField.focus();
   if(mode!=='sitemap')websiteField?.focus();
  }
  if(termsField instanceof HTMLInputElement)termsField.checked=true;
  if(dataPolicyField instanceof HTMLInputElement)dataPolicyField.checked=true;
  setFormMode('edit',website);
  form.scrollIntoView({behavior:'smooth',block:'start'});
 };
 const stopEditWebsite=()=>{
  editingWebsiteId='';
  if(form instanceof HTMLFormElement)safeFormReset(form);
  setFormMode('new');
 };
 const resetIntegrationCards=()=>{
  integrationCopyState.siteCode='';
  integrationCopyState.universal='';
  setBox(siteCodeBox,'Select website and click Install Code.');
  setBox(universalBox,'Select website and click Install Code.');
  setBox(policySummaryBox,'Select website and click Install Code.');
  setBox(guideBox,'1) Select website row -> click "3. Install Code".\n2) Copy Universal Install Code.\n3) Paste once before </body> in your global template.\n4) Open one live page and confirm script loads.\n5) Click "4. Final Verify".');
  if(fixedUnitsBox)fixedUnitsBox.innerHTML=DOMPurify.sanitize('<p class="muted">No live ad types selected yet. Universal install code remains the same.</p>');
 };
 const copyFromState=async(key,okLabel)=>{
  const value=String(integrationCopyState[key]||'').trim();
  if(!value){toast('Load integration details first, then copy.');return;}
  try{
   await copyText(value);
   toast(okLabel);
  }catch(err){toast(errMsg(err));}
 };
 const renderIntegrationCards=(website,info)=>{
 const install=info?.install||{};
 const variants=install.advanced_variants||{};
 const siteCode=String(info?.integration_code||'').trim();
 const universalUrl=String(install.universal_script_url||'').trim();
 const universal=ensureHttpsSnippet(String(install.universal_snippet_template||'').trim());
 const scrollVariant=ensureHttpsSnippet(String(variants.scroll_feed||'').trim());
  integrationCopyState.siteCode=siteCode;
  integrationCopyState.universal=universal;
  const domain=website?.domain||website?.website_url||info?.domain||'-';
  const policyLinks=Array.isArray(info?.policy_links)?info.policy_links:[];
  const policyFind=(keyword)=>policyLinks.find((url)=>String(url).toLowerCase().includes(keyword))||null;
  const corePolicies=[
   {label:'Terms of Service',url:policyFind('terms')},
   {label:'Privacy Policy',url:policyFind('privacy')},
   {label:'Cookie Policy',url:policyFind('cookie')},
   {label:'Publisher Policy',url:policyFind('publisher')},
   {label:'Ad Content Policy',url:policyFind('ad-content')},
   {label:'Compliance Policy',url:policyFind('compliance')},
  ];
  const siteCodeSummary=[
   `Publisher Site Code: ${siteCode||'-'}`,
   `Domain: ${domain}`,
   `Universal Script URL: ${universalUrl||'-'}`,
   '',
   'Universal install URL already embeds this site code.',
    'For security, low-level verification values are managed internally.',
   ].join('\n');
  setBox(siteCodeBox,siteCodeSummary);
  setBox(universalBox,universal||'Universal install code unavailable.');
  if(policySummaryBox){
   const statusRows=[
    `Domain ownership: ${website?.domain_verified?'CONNECTED':'NOT CONNECTED'}`,
    `Sitemap URL: ${website?.sitemap_url?'CONNECTED':'NOT CONNECTED'}`,
    `Policy pages scan: ${website?.sitemap_policy_verified?'CONNECTED':'NOT CONNECTED'}`,
    `Install code detection: ${website?.integration_snippet_verified?'CONNECTED':'NOT CONNECTED'}`,
    `Final approval: ${String(website?.status||'').toUpperCase()==='APPROVED'&&website?.verified_at?'CONNECTED':'NOT CONNECTED'}`,
   ];
   const policyRows=corePolicies.map((policy)=>`- ${policy.label}: ${policy.url?policy.url:'Missing in platform list'}`);
   policySummaryBox.textContent=[
    'FINAL VERIFY CHECKLIST',
    ...statusRows.map((row)=>`- ${row}`),
    '',
    'Required policy pages to include in your sitemap:',
    ...policyRows,
    '',
    'Note: Final Verify will pass only when policy pages are reachable and install code is detected on live website pages.',
   ].join('\n');
  }
  if(guideBox){
   guideBox.textContent=[
    'ACTIVATION GUIDE',
    '1) Run Auto Verify for ownership check.',
    '2) Click "Copy Universal Code".',
    '3) Paste one script before </body> in your live template.',
    '4) Publish and open at least one live page.',
    '5) Click "4. Final Verify".',
    `6) Approved status for ${domain} means ad serving is active.`,
    '',
    'Optional: Scroll feed mode snippet',
    scrollVariant||'Not available.',
   ].join('\n');
  }

  const adUnits=(Array.isArray(info?.ad_units)?info.ad_units:[]).filter((unit)=>['DISPLAY','IN_FEED','MULTIPLEX'].includes(customAdExperienceMeta(unit).formatKey));
  if(fixedUnitsBox){
   if(!adUnits.length){
    fixedUnitsBox.innerHTML=DOMPurify.sanitize('<p class="muted">No live ad types selected yet. Add them from the website row before or after approval. Universal install code remains the same.</p>');
  }else{
    fixedUnitsBox.innerHTML=DOMPurify.sanitize(`<p class="muted">Universal install code is stable and shared across all websites in this account. Change only the allowed ad types here. No new install code is generated.</p><div class="summary-status-row mt-1">${adUnits.map((unit)=>{const meta=customAdExperienceMeta(unit);return `<span class="summary-pill ${unit?.is_active?'ok':'missing'}">${esc(meta.formatLabel)}</span>`;}).join('')}</div><div class="integration-adtype-list mt-1">${adUnits.map((unit)=>{const meta=customAdExperienceMeta(unit);return `<article class="integration-adtype-item"><strong>${esc(meta.formatLabel)}</strong><p class="muted">${esc(meta.layoutLabel)} | ${esc(meta.modeLabel)} | ${esc(meta.size)}</p><div>${pill(unit?.is_active?'ACTIVE':'INACTIVE')}</div></article>`;}).join('')}</div>`);
  }
 }
 };
 const websiteInput=form?.querySelector('input[name="website_url"]');
 const sitemapInput=form?.querySelector('input[name="sitemap_url"]');
 autoNormalizeUrlField(websiteInput,normalizeWebsiteUrlInput);
 autoNormalizeUrlField(sitemapInput,normalizeSitemapUrlInput);
 if(manualVerifyMethodSelect instanceof HTMLSelectElement){
  manualVerifyMethodSelect.value='AUTO';
 }
 setStatus(defaultStatus);
 resetIntegrationCards();
 setFormMode('new');
 cancelWebsiteEditBtn?.addEventListener('click',()=>stopEditWebsite());

 document.getElementById('copySiteCodeBtn')?.addEventListener('click',()=>copyFromState('siteCode','Publisher Site Code copied.'));
 document.getElementById('copyUniversalInstallBtn')?.addEventListener('click',()=>copyFromState('universal','Universal install code copied.'));
 const closeWebsiteVerificationScanner=()=>{
  if(websiteVerificationScannerRunning)return;
  setWebsiteVerificationScannerOpen(false);
 };
 websiteVerificationScannerDoneBtn?.addEventListener('click',()=>closeWebsiteVerificationScanner());
 websiteVerificationScanner?.addEventListener('click',(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  if(target.dataset.action==='close-website-scanner')closeWebsiteVerificationScanner();
 });
 document.addEventListener('keydown',(event)=>{
  if(event.key==='Escape'&&websiteVerificationScanner instanceof HTMLElement&&!websiteVerificationScanner.classList.contains('hidden')){
   if(websiteVerificationScannerRunning)return;
   closeWebsiteVerificationScanner();
  }
 });

 form?.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);
  if(!formEl)return;
  const v=formToObject(formEl);
  if(String(v.accept_terms||'')!=='ACCEPTED'||String(v.accept_data_policy||'')!=='ACCEPTED')return toast('Accept the publisher and privacy agreements to continue.');
  try{
   const websiteUrl=normalizeWebsiteUrlInput(v.website_url);
   const sitemapUrl=String(v.sitemap_url||'').trim()?normalizeSitemapUrlInput(v.sitemap_url):'';
   const autoVerify=isChecked(v.auto_verify);
   let websiteId=editingWebsiteId;
   let resp;
   if(editingWebsiteId){
    const updated=extractData(await request(`/api/publishers/websites/${encodeURIComponent(editingWebsiteId)}`,{method:'PATCH',body:{website_url:websiteUrl,sitemap_url:sitemapUrl||undefined}}));
    websiteId=String(updated?.id||editingWebsiteId);
    if(autoVerify&&websiteId){
     resp=extractData(await request(`/api/publishers/websites/${encodeURIComponent(websiteId)}/auto-verify`,{method:'POST'}));
    }
   }else{
    resp=extractData(await request('/api/publishers/websites',{method:'POST',body:{website_url:websiteUrl,sitemap_url:sitemapUrl||undefined,accept_terms:true,accept_data_policy:true,terms_version:TERMS_VERSION,auto_verify:autoVerify}}));
    websiteId=String(resp?.publisher?.id||'');
   }
   stopEditWebsite();
   await loadWebsites();
   renderWebsites();
   const registered=websiteId&&state.websites.find((x)=>x.id===websiteId);
   if(registered?.id){
    try{
     const info=extractData(await request(`/api/publishers/websites/${encodeURIComponent(registered.id)}/integration`));
     await setWebsiteStatusWithDiagnostics(registered);
     renderIntegrationCards(registered,info);
    }catch{
     await setWebsiteStatusWithDiagnostics(
      registered,
      'Website registered. Integration code will appear after domain verification, sitemap checks, and final verification.'
     );
     resetIntegrationCards();
    }
   }
   const verified=Boolean(resp?.verification?.verified)||Boolean(registered?.domain_verified);
   toast(verified?'Domain verified. Run Final Verify next.':'Website saved. Complete domain verification next.');
  }catch(err){toast(errMsg(err));}
 });

 document.getElementById('loadProfileBtn')?.addEventListener('click',async()=>{
  try{
    await loadWebsites();
    try{await loadAdUnits();}catch{state.adUnits=[];}
    renderWebsites();
    const primaryVisibleWebsite=state.websites.find((website)=>!website?.is_archived);
    if(primaryVisibleWebsite){
     await setWebsiteStatusWithDiagnostics(primaryVisibleWebsite);
    }else{
     setStatus(defaultStatus);
    resetIntegrationCards();
   }
  }catch(err){toast(errMsg(err));}
 });

 const body=document.getElementById('websitesTableBody');
 body?.addEventListener('submit',async(e)=>{
  const formEl=e.target;
  if(!(formEl instanceof HTMLFormElement))return;
  if(formEl.dataset.role!=='website-delivery-form')return;
  e.preventDefault();
  const websiteId=String(formEl.dataset.websiteId||'').trim();
  try{
   const website=state.websites.find((w)=>String(w?.id||'')===websiteId);
   if(!website)throw new Error('Website not found. Refresh list and retry.');
   if(!canConfigureWebsiteDelivery(website)){
    throw new Error('Verify domain first. Ad type controls unlock once domain is verified and the permanent site code is generated.');
   }
   const selectedFormats=[...new Set(Array.from(formEl.querySelectorAll('input[name="selected_ad_formats"]'))
    .filter((input)=>input instanceof HTMLInputElement&&input.checked)
    .map((input)=>normalizeCustomAdFormat(input.value)))];
   const desiredSelections=selectedFormats.map((formatKey)=>buildWebsiteDefaultAdSelection(formatKey,'WEB'));
   const desiredPlacements=new Set(desiredSelections.map((selection)=>selection.selectionToken));
   const existingRules=websiteDeliveryRulesFor(websiteId,{includeArchived:true});
   const activeRules=existingRules.filter((unit)=>!Boolean(unit?.is_archived));
   const activePlacements=new Set(activeRules.map((unit)=>String(unit?.placement||'').trim()).filter(Boolean));
   const archivedByPlacement=new Map();
   existingRules
    .filter((unit)=>Boolean(unit?.is_archived))
    .forEach((unit)=>{
     const placement=String(unit?.placement||'').trim();
     const ruleId=String(unit?.id||'').trim();
     if(placement&&ruleId&&!archivedByPlacement.has(placement))archivedByPlacement.set(placement,ruleId);
    });
   for(const selection of desiredSelections){
    if(!activePlacements.has(selection.selectionToken)&&archivedByPlacement.has(selection.selectionToken)){
     await request(`/api/publishers/ad-units/${encodeURIComponent(archivedByPlacement.get(selection.selectionToken))}/restore`,{method:'PATCH'});
    }
    const generatedRuleName=`${selection.formatKey.toLowerCase()}-${selection.layoutKey.toLowerCase().replace(/_/g,'-')}-${selection.platform.toLowerCase()}`;
    await request('/api/publishers/ad-units',{method:'POST',body:{
     website_id:websiteId,
     name:generatedRuleName,
     size:selection.size,
     platform:selection.platform,
     category:'GENERAL',
     placement:selection.selectionToken,
     ads_per_page:1,
     creative_preference:'BOTH',
     display_preferences:selection.displayPreferences,
     delivery_mode:'IMMEDIATE',
     refresh_interval_seconds:0,
     accept_ad_policy:true
    }});
   }
   for(const rule of activeRules){
    const ruleId=String(rule?.id||'').trim();
    const placement=String(rule?.placement||'').trim();
    if(!ruleId||desiredPlacements.has(placement))continue;
    await request(`/api/publishers/ad-units/${encodeURIComponent(ruleId)}`,{method:'DELETE'});
   }
   await loadAdUnits();
   await loadWebsites();
   renderWebsites();
   toast(selectedFormats.length?`Ad type selection updated. ${selectedFormats.length} live ad type${selectedFormats.length===1?'':'s'} enabled.`:'Ad type selection cleared. No live ad types are enabled.');
  }catch(err){
   const message=errMsg(err);
   setCampaignSubmissionStatus('Launch blocked',message);
   toast(message);
  }
 });
 body?.addEventListener('click',async(e)=>{
  const t=e.target;
  if(!(t instanceof HTMLElement))return;
  try{
   if(t.dataset.action==='copy-website-universal'){
    const websiteId=String(t.dataset.websiteId||t.dataset.id||'').trim();
    if(!websiteId){toast('Website not found for copy action.');return;}
    const info=extractData(await request(`/api/publishers/websites/${encodeURIComponent(websiteId)}/integration`));
    const install=info?.install||{};
    const code=ensureHttpsSnippet(String(install.universal_snippet_template||'').trim())||String(info?.integration_code||'').trim();
    if(!code){toast('Universal install code not available yet.');return;}
    await copyText(code);
    toast('Universal install code copied.');
    return;
   }

   if(t.dataset.action==='delete-website-delivery-rule'){
    const ruleId=String(t.dataset.id||'').trim();
    if(!ruleId){toast('Rule not found for delete action.');return;}
     if(!confirm('Delete this ad type selection from the active workspace? Protected delivery records will remain retained internally.'))return;
     await request(`/api/publishers/ad-units/${encodeURIComponent(ruleId)}`,{method:'DELETE'});
     await loadAdUnits();
     renderWebsites();
     toast('Ad type selection deleted from active workspace.');
     return;
    }

   if(t.dataset.action==='restore-website-delivery-rule'){
    const ruleId=String(t.dataset.id||'').trim();
    if(!ruleId){toast('Rule not found for restore action.');return;}
    await request(`/api/publishers/ad-units/${encodeURIComponent(ruleId)}/restore`,{method:'PATCH'});
    await loadAdUnits();
    renderWebsites();
    toast('Ad type selection restored.');
    return;
   }

   const id=t.dataset.id;
   if(!id)return;

   if(t.dataset.action==='edit-website'){
    const current=state.websites.find((x)=>x.id===id);
    if(!current){toast('Website not found. Refresh and retry.');return;}
    if(current?.is_archived){toast('Restore this website first before editing it.');return;}
    startEditWebsite(current,'full');
    toast('Edit mode enabled. Update website details and click "Save Website Changes".');
    return;
   }

   if(t.dataset.action==='update-sitemap'){
    const current=state.websites.find((x)=>x.id===id);
    if(!current){toast('Website not found. Refresh and retry.');return;}
    if(current?.is_archived){toast('Restore this website first before updating sitemap.');return;}
    startEditWebsite(current,'sitemap');
    toast('Sitemap update mode enabled. Update sitemap and click "Save Website Changes".');
    return;
   }

   if(t.dataset.action==='auto-verify-domain'){
   const vr=extractData(await request(`/api/publishers/websites/${encodeURIComponent(id)}/auto-verify`,{method:'POST'}));
   toast(vr?.verification?.verified?'Auto verification passed. Run Final Verify next.':'Auto verification failed. Choose a manual method and retry.');
   await loadWebsites();
   renderWebsites();
   const current=state.websites.find((x)=>x.id===id);
    if(current)await setWebsiteStatusWithDiagnostics(current,'',{includeDiagnostics:true});
    return;
   }

   if(t.dataset.action==='verify-domain'){
   const selected=manualVerifyMethodSelect instanceof HTMLSelectElement?manualVerifyMethodSelect.value:'AUTO';
   const method=String(selected||'AUTO').trim().toUpperCase();
   if(!['AD_CODE_SNIPPET','ADS_TXT','AUTO','META_TAG','DNS_TXT','HTML_FILE'].includes(method)){toast('Invalid method.');return;}
    toast('Verification instructions updated in Connection Status box.');
    await runWebsiteVerificationScanner({websiteId:id,actionKind:'manual',method});
    return;
   }

   if(t.dataset.action==='copy-integration'){
    const info=extractData(await request(`/api/publishers/websites/${encodeURIComponent(id)}/integration`));
    const install=info?.install||{};
    const code=ensureHttpsSnippet(String(install.universal_snippet_template||'').trim())||String(info.integration_code||'').trim();
    if(!code){toast('Install code not available yet.');return;}
    await copyText(code);
    toast('Install code copied.');
    return;
   }

   if(t.dataset.action==='show-integration'){
    const info=extractData(await request(`/api/publishers/websites/${encodeURIComponent(id)}/integration`));
    const current=state.websites.find((x)=>x.id===id);
    await setWebsiteStatusWithDiagnostics(current,'',{includeDiagnostics:true});
    renderIntegrationCards(current,info);
    return;
   }

   if(t.dataset.action==='restore-website'){
    await request(`/api/publishers/websites/${encodeURIComponent(id)}/restore`,{method:'PATCH'});
    await loadWebsites();
    try{await loadAdUnits();}catch{state.adUnits=[];}
    renderWebsites();
    const current=state.websites.find((x)=>x.id===id);
    if(current)await setWebsiteStatusWithDiagnostics(current,'Website restored. Re-check verification and delivery readiness before sending live traffic.',{includeDiagnostics:true});
    toast('Website restored.');
    return;
   }

   if(t.dataset.action==='awaiting-admin'){
    toast('Approval request already sent. Please wait for admin review.');
    const current=state.websites.find((x)=>x.id===id);
    if(current)await setWebsiteStatusWithDiagnostics(current,'',{includeDiagnostics:true});
    return;
   }

   if(t.dataset.action==='final-verify'){
     const current=state.websites.find((x)=>x.id===id);
     const deliveryRules=websiteDeliveryRulesFor(id).filter((unit)=>Boolean(unit?.is_active));
     if(deliveryRules.length<1){
      toast('Add at least one active custom ad selection before Final Verify.');
      return;
     }
     const requestedDailyAds=resolveWebsiteRequestedDailyAds(current,false);
     await runWebsiteVerificationScanner({websiteId:id,actionKind:'final',requestedDailyAds});
    return;
   }

   if(t.dataset.action==='request-unlimited'){
    const current=state.websites.find((x)=>x.id===id);
    const deliveryRules=websiteDeliveryRulesFor(id).filter((unit)=>Boolean(unit?.is_active));
    if(deliveryRules.length<1){
     toast('Add at least one active custom ad selection before requesting unlimited volume.');
     return;
    }
    if(!confirm('Request unlimited ads/day for this website? This will send the website back to admin review.'))return;
    const vr=extractData(await request(`/api/publishers/websites/${encodeURIComponent(id)}/final-verify`,{method:'POST',body:{requested_daily_ads:WEBSITE_UNLIMITED_DAILY_ADS_LIMIT}}));
    toast(vr?.submitted_for_admin_approval?'Unlimited ads/day request sent to admin review.':'Unlimited request could not be submitted. Review the checklist and retry.');
    setStatus(formatFinalVerificationResult(vr));
    await loadWebsites();
    renderWebsites();
    const currentWebsite=state.websites.find((x)=>x.id===id);
    if(currentWebsite)await setWebsiteStatusWithDiagnostics(currentWebsite,'',{includeDiagnostics:true});
    return;
   }

   if(t.dataset.action==='delete-website'){
    if(!confirm('Delete this website from the active workspace? Protected records will remain retained internally for safety.'))return;
    await request(`/api/publishers/websites/${encodeURIComponent(id)}`,{method:'DELETE'});
    if(editingWebsiteId===id)stopEditWebsite();
      setStatus(defaultStatus);
      resetIntegrationCards();
    await loadWebsites();
    try{await loadAdUnits();}catch{state.adUnits=[];}
    renderWebsites();
    const primaryVisibleWebsite=state.websites.find((website)=>!website?.is_archived);
    if(primaryVisibleWebsite)await setWebsiteStatusWithDiagnostics(primaryVisibleWebsite);
    toast('Website deleted from active workspace.');
    return;
   }
  }catch(err){toast(errMsg(err));}
 });

 const refreshWebsitesPage=async(silent=false)=>{
  try{
   const [websitesResult,adUnitsResult]=await Promise.allSettled([loadWebsites(),loadAdUnits()]);
   if(websitesResult.status==='rejected')throw websitesResult.reason;
   if(adUnitsResult.status==='rejected')state.adUnits=[];
   renderWebsites();
    const primaryVisibleWebsite=state.websites.find((website)=>!website?.is_archived);
    if(primaryVisibleWebsite)await setWebsiteStatusWithDiagnostics(primaryVisibleWebsite);
    else setStatus(defaultStatus);
  }catch(err){
   if(!silent)toast(errMsg(err));
  }
 };
 refreshWebsitesPage(false).catch(()=>{});
 startPageAutoRefresh(()=>refreshWebsitesPage(true));
}

function bindInventoryPage(){
 navigateReplace('websites.html');
}

function bindAdUnitsPage(){
 bindCommonLayout();
 const campaignForm=document.getElementById('createCampaignForm');
 const campaignProgressBox=document.getElementById('campaignProgressBox');
 const campaignCreativeMode=document.getElementById('campaignCreativeMode');
 const campaignScheduleMode=document.getElementById('campaignScheduleMode');
 const campaignImageInput=campaignForm?.querySelector('input[name="image_url"]');
 const campaignImageFileInput=document.getElementById('campaignImageFile');
 const uploadCampaignImageBtn=document.getElementById('uploadCampaignImageBtn');
 const campaignTargetInput=campaignForm?.querySelector('input[name="target_url"]');
 const campaignBillingModelSelect=campaignForm?.querySelector('select[name="billing_model"]');
 const campaignEndInput=campaignForm?.querySelector('input[name="end_date"]');
 const campaignPlatformSelect=campaignForm?.querySelector('select[name="platform"]');
 const campaignCategorySelect=campaignForm?.querySelector('select[name="category"]');
 const campaignGeoTargets=document.getElementById('campaignGeoTargets');
 const campaignGeoSearch=document.getElementById('campaignGeoSearch');
 const campaignGeoSelectAllBtn=document.getElementById('campaignGeoSelectAllBtn');
 const campaignGeoClearBtn=document.getElementById('campaignGeoClearBtn');
 const campaignGeoHint=document.getElementById('campaignGeoHint');
 const campaignFormatAccessInputs=Array.from(document.querySelectorAll('input[name="campaign_format_access"]'));
 const campaignBuilderSummary=document.getElementById('campaignBuilderSummary');
 const campaignRecommendedNote=document.getElementById('campaignRecommendedNote');
 const campaignBuilderMetricFormat=document.getElementById('campaignBuilderMetricFormat');
 const campaignBuilderMetricAccess=document.getElementById('campaignBuilderMetricAccess');
 const campaignBuilderMetricAsset=document.getElementById('campaignBuilderMetricAsset');
 const campaignBuilderMetricLayout=document.getElementById('campaignBuilderMetricLayout');
 const campaignAccessHint=document.getElementById('campaignAccessHint');
  const campaignBuilderEditorPreview=document.getElementById('campaignBuilderEditorPreview');
const campaignBuilderEditor=document.getElementById('campaignBuilderEditor');
const openCampaignEditorBtn=document.getElementById('openCampaignEditorBtn');
const resetCampaignBuilderBtn=document.getElementById('resetCampaignBuilderBtn');
const campaignSelectedPreviewActions=document.getElementById('campaignSelectedPreviewActions');
const campaignBuilderEditorDoneBtn=document.getElementById('campaignBuilderEditorDoneBtn');
 const campaignEditorBackBtn=document.getElementById('campaignEditorBackBtn');
 const campaignEditorNextBtn=document.getElementById('campaignEditorNextBtn');
 const campaignEditorFooterNote=document.getElementById('campaignEditorFooterNote');
 const campaignEditorStepPills=Array.from(document.querySelectorAll('[data-editor-step-pill]'));
 const campaignEditorStepPages=Array.from(campaignBuilderEditor?.querySelectorAll('[data-campaign-editor-page]')||[]);
 const campaignEditorPreviewTargets=Array.from(document.querySelectorAll('[data-campaign-editor-preview]'));
 const campaignEditorStage=campaignBuilderEditor?.querySelector('.campaign-builder-editor-stage');
 const campaignEditorBody=campaignBuilderEditor?.querySelector('.campaign-builder-editor-body');
 const campaignBuilderAssetStatus=document.getElementById('campaignBuilderAssetStatus');
 const campaignAssetModeInputs=Array.from(document.querySelectorAll('input[name="campaign_asset_mode"]'));
 const campaignBuilderMediaFields=document.getElementById('campaignBuilderMediaFields');
 const campaignBuilderTextOnlyNote=document.getElementById('campaignBuilderTextOnlyNote');
 const campaignQuickSizePresets=document.getElementById('campaignQuickSizePresets');
 const campaignSelectedAdSizeHint=document.getElementById('campaignSelectedAdSizeHint');
 const campaignBuilderMediaOnlyFields=Array.from(document.querySelectorAll('[data-campaign-media-only="true"]'));
 const campaignBuilderWidth=document.getElementById('campaignBuilderWidth');
 const campaignBuilderHeight=document.getElementById('campaignBuilderHeight');
 const campaignBuilderTextPosition=document.getElementById('campaignBuilderTextPosition');
 const campaignBuilderMediaFit=document.getElementById('campaignBuilderMediaFit');
 const campaignBuilderContentBalance=document.getElementById('campaignBuilderContentBalance');
const campaignBuilderHeadline=document.getElementById('campaignBuilderHeadline');
const campaignBuilderSecondaryTitle=document.getElementById('campaignBuilderSecondaryTitle');
const campaignBuilderDescription=document.getElementById('campaignBuilderDescription');
const campaignBuilderCta=document.getElementById('campaignBuilderCta');
 const campaignBuilderTheme=document.getElementById('campaignBuilderTheme');
 const campaignFundingStatus=document.getElementById('campaignFundingStatus');
 const campaignFundingNote=document.getElementById('campaignFundingNote');
 const campaignSubmissionStatus=document.getElementById('campaignSubmissionStatus');
let campaignPrimaryFormatKey='DISPLAY';
let campaignLocalImagePreviewUrl='';
let campaignLocalPreviewObjectUrl='';
const campaignBrokenImageUrls=new Set();
let lastCampaignImageErrorUrl='';
let campaignSetupDirty=false;
let campaignLastInteractionAt=0;
let campaignDraftSaveTimer=0;
let campaignAssetUploadStatus='IDLE';
let campaignAssetUploadError='';
let campaignAssetUploadPromise=null;
let campaignAssetUploadSignature='';
let campaignAssetUploadToken=0;
let campaignAssetUploadedUrl='';
let campaignAssetManualUrlOverride=false;
let campaignImageUrlProgrammaticUpdate=false;
const markCampaignSetupDirty=()=>{campaignSetupDirty=true;campaignLastInteractionAt=Date.now();if(campaignDraftSaveTimer)window.clearTimeout(campaignDraftSaveTimer);campaignDraftSaveTimer=window.setTimeout(()=>{campaignDraftSaveTimer=0;persistCampaignDraft();},220);};
const resetCampaignSetupDirty=()=>{campaignSetupDirty=false;};
const setCampaignSubmissionStatus=(title,message)=>{
if(!(campaignSubmissionStatus instanceof HTMLElement))return;
 campaignSubmissionStatus.innerHTML=DOMPurify.sanitize(`<p><strong>${esc(title||'Launch guardrail')}</strong></p><p class="muted">${esc(message||'')}</p>`);
};
const campaignSelectedFile=()=>campaignImageFileInput instanceof HTMLInputElement&&campaignImageFileInput.files&&campaignImageFileInput.files[0]?campaignImageFileInput.files[0]:null;
const campaignFileSignature=(file)=>file instanceof File?`${String(file.name||'')}|${Number(file.size||0)}|${Number(file.lastModified||0)}|${String(file.type||'')}`:'';
const resetCampaignAssetUploadState=(options={})=>{
 const preserveUploadedUrl=Boolean(options&&options.preserveUploadedUrl);
 campaignAssetUploadStatus='IDLE';
 campaignAssetUploadError='';
 campaignAssetUploadPromise=null;
 campaignAssetUploadSignature='';
 campaignAssetUploadToken+=1;
 campaignAssetManualUrlOverride=false;
 if(!preserveUploadedUrl)campaignAssetUploadedUrl='';
};
const syncCampaignAssetUploadButton=()=>{
 if(!(uploadCampaignImageBtn instanceof HTMLButtonElement))return;
 const assetMode=selectedCampaignAssetMode();
 const hasFile=campaignSelectedFile() instanceof File;
 uploadCampaignImageBtn.textContent=
  assetMode==='TEXT_ONLY'?'Upload Asset':
  campaignAssetUploadStatus==='UPLOADING'?'Uploading...':
  campaignAssetUploadStatus==='SUCCESS'&&hasFile?'Uploaded':
  campaignAssetUploadStatus==='ERROR'&&hasFile?'Retry Upload':
  'Upload Asset';
 uploadCampaignImageBtn.disabled=assetMode==='TEXT_ONLY'||campaignAssetUploadStatus==='UPLOADING';
};
const ensureCampaignAssetUploaded=async(options={})=>{
 const manual=Boolean(options&&options.manual);
 const silent=Boolean(options&&options.silent);
 const builder=campaignBuilderState();
 if(builder.assetMode==='TEXT_ONLY')return '';
 const file=campaignSelectedFile();
 if(!(file instanceof File))return String(builder.imageUrl||'').trim();
 const signature=campaignFileSignature(file);
 if(campaignAssetUploadStatus==='SUCCESS'&&campaignAssetUploadSignature===signature&&campaignAssetUploadedUrl){
  if(manual&&!silent)toast('Creative asset already auto-uploaded and saved.');
  return campaignAssetUploadedUrl;
 }
 if(campaignAssetUploadPromise&&campaignAssetUploadSignature===signature){
  const existingUrl=await campaignAssetUploadPromise;
  if(manual&&!silent&&existingUrl)toast('Creative asset uploaded and URL filled.');
  return existingUrl;
 }
 campaignAssetUploadStatus='UPLOADING';
 campaignAssetUploadError='';
 campaignAssetUploadSignature=signature;
 campaignAssetUploadedUrl='';
 const uploadToken=campaignAssetUploadToken+1;
 campaignAssetUploadToken=uploadToken;
 syncCampaignAssetUploadButton();
 renderCampaignBuilder();
 renderCampaignProgress();
 const task=uploadCampaignMedia(file)
  .then((url)=>{
   const normalizedUrl=String(url||'').trim();
   if(uploadToken!==campaignAssetUploadToken)return normalizedUrl;
   campaignAssetUploadStatus='SUCCESS';
   campaignAssetUploadPromise=null;
   campaignAssetUploadedUrl=normalizedUrl;
   campaignAssetManualUrlOverride=false;
   if(campaignImageInput instanceof HTMLInputElement){
    campaignImageUrlProgrammaticUpdate=true;
    campaignImageInput.value=normalizedUrl;
    campaignImageUrlProgrammaticUpdate=false;
   }
   campaignBrokenImageUrls.delete(normalizedUrl);
   lastCampaignImageErrorUrl='';
   resetCampaignLocalPreview();
   persistCampaignDraft();
   syncCampaignAssetUploadButton();
   renderCampaignBuilder();
   renderCampaignProgress();
   if(manual&&!silent)toast('Creative asset uploaded and URL filled.');
   return normalizedUrl;
  })
  .catch((error)=>{
   if(uploadToken===campaignAssetUploadToken){
    campaignAssetUploadStatus='ERROR';
    campaignAssetUploadPromise=null;
    campaignAssetUploadError=errMsg(error);
    campaignAssetUploadedUrl='';
    syncCampaignAssetUploadButton();
    renderCampaignBuilder();
    renderCampaignProgress();
   }
   if(manual&&!silent)toast(errMsg(error));
   throw error;
  });
 campaignAssetUploadPromise=task;
 return task;
};
const ensureCampaignVideoPreviewModal=()=>{
 let modal=document.getElementById('campaignVideoPreviewModal');
 if(modal instanceof HTMLElement)return modal;
 modal=document.createElement('div');
 modal.id='campaignVideoPreviewModal';
 modal.className='campaign-video-preview-modal hidden';
 modal.innerHTML=`<div class="campaign-video-preview-backdrop" data-action="close-campaign-video-preview"></div>
  <div class="campaign-video-preview-card" role="dialog" aria-modal="true" aria-labelledby="campaignVideoPreviewTitle">
   <div class="campaign-video-preview-head">
    <div>
     <p class="eyebrow">Video Preview</p>
     <h3 id="campaignVideoPreviewTitle">Selected Video Ad</h3>
    </div>
    <button type="button" class="btn btn-light" data-action="close-campaign-video-preview">Close</button>
   </div>
   <div class="campaign-video-preview-stage"><div id="campaignVideoPreviewSurface" class="campaign-video-preview-surface"></div></div>
   <div class="campaign-video-preview-foot"><p id="campaignVideoPreviewMeta" class="muted">Preview actual playback inside the final ad template.</p></div>
  </div>`;
 document.body.appendChild(modal);
 const closeModal=()=>{
  modal.classList.add('hidden');
  const player=modal.querySelector('#campaignVideoPreviewPlayer');
  if(player instanceof HTMLVideoElement){
   player.pause();
   player.removeAttribute('src');
   try{player.load();}catch{}
  }
  const surface=modal.querySelector('#campaignVideoPreviewSurface');
  if(surface instanceof HTMLElement)surface.innerHTML=DOMPurify.sanitize('');
 };
 modal.addEventListener('click',(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  if(target.dataset.action==='close-campaign-video-preview')closeModal();
 });
 document.addEventListener('keydown',(event)=>{
  if(event.key==='Escape'&&!modal.classList.contains('hidden'))closeModal();
 });
 return modal;
};
const buildCampaignPreviewCardOptions=(builder)=>{
 if(!builder||typeof builder!=='object')return null;
 return {
  platform:builder.platform,
  placement:builder.selectionToken,
  display_preferences:builder.creativePayload,
  targetUrl:builder.targetUrl,
  headline:builder.headline,
  secondaryTitle:builder.secondaryTitle,
  description:builder.description,
  ctaLabel:builder.ctaLabel,
  brandName:builder.brandName,
  sponsorLabel:builder.sponsorLabel,
  theme:builder.theme,
  imageUrl:builder.previewImageUrl,
  assetKind:builder.assetKind,
  assetMode:builder.assetMode,
  editable:false,
 };
};
const openCampaignVideoPreview=({url,title='Selected video ad',builder=null}={})=>{
 const source=String(url||'').trim();
 if(!source)return;
 const modal=ensureCampaignVideoPreviewModal();
 const titleNode=modal.querySelector('#campaignVideoPreviewTitle');
 const metaNode=modal.querySelector('#campaignVideoPreviewMeta');
 const surface=modal.querySelector('#campaignVideoPreviewSurface');
 if(titleNode instanceof HTMLElement)titleNode.textContent=String(title||'Selected video ad').trim()||'Selected video ad';
 if(metaNode instanceof HTMLElement)metaNode.textContent=builder&&builder.size?`Preview actual playback inside the ${builder.size} ad template.`:'Preview actual playback inside the final ad template.';
 if(surface instanceof HTMLElement){
  const previewOptions=buildCampaignPreviewCardOptions(builder)||{};
  surface.innerHTML=DOMPurify.sanitize(renderCustomAdPreviewCard({...previewOptions,imageUrl:source,assetKind:'VIDEO',assetMode:'MEDIA'}));
  const frame=surface.querySelector('.custom-ad-preview-video-frame');
  if(frame instanceof HTMLElement){
   frame.classList.add('has-live-video','is-ready');
   frame.innerHTML=DOMPurify.sanitize('<video id="campaignVideoPreviewPlayer" class="custom-ad-preview-video-frame-media custom-ad-preview-video-frame-player" controls playsinline preload="metadata"></video>');
  }else{
   surface.innerHTML=DOMPurify.sanitize('<video id="campaignVideoPreviewPlayer" class="custom-ad-preview-video-frame-player" controls playsinline preload="metadata"></video>');
  }
  const player=surface.querySelector('#campaignVideoPreviewPlayer');
  if(player instanceof HTMLVideoElement){
   player.src=source;
   player.muted=true;
   player.defaultMuted=true;
   player.loop=true;
   player.autoplay=true;
   player.playsInline=true;
   player.currentTime=0;
   const previewPlayback=player.play();
   if(previewPlayback&&typeof previewPlayback.catch==='function')previewPlayback.catch(()=>{});
  }
 }
 modal.classList.remove('hidden');
};
 const ensureCampaignVariantLabModal=()=>{
  let modal=document.getElementById('campaignVariantLabModal');
  if(modal instanceof HTMLElement)return modal;
  modal=document.createElement('div');
  modal.id='campaignVariantLabModal';
  modal.className='campaign-variant-lab-modal hidden';
  modal.innerHTML=`<div class="campaign-variant-lab-backdrop" data-action="close-variant-lab"></div>
   <div class="campaign-variant-lab-card" role="dialog" aria-modal="true" aria-labelledby="campaignVariantLabTitle">
    <div class="campaign-variant-lab-head">
     <div>
      <p class="eyebrow">AI Variant Lab</p>
      <h3 id="campaignVariantLabTitle">Creative Variant Pack</h3>
     </div>
     <button type="button" class="btn btn-light" data-action="close-variant-lab">Close</button>
    </div>
    <div id="campaignVariantLabBody" class="campaign-variant-lab-body"><p class="muted">Loading creative variants...</p></div>
    <div class="campaign-variant-lab-foot">
     <p id="campaignVariantLabMeta" class="muted">Preview generated variants and launch a compact A/B pack when ready.</p>
     <div class="action-row">
      <button id="campaignVariantLabLaunchBtn" class="btn btn-dark" type="button">Launch A/B Pack</button>
     </div>
    </div>
   </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click',(event)=>{
   const target=event.target;
   if(!(target instanceof HTMLElement))return;
   if(target.dataset.action==='close-variant-lab')modal.classList.add('hidden');
  });
  document.addEventListener('keydown',(event)=>{
   if(event.key==='Escape'&&!modal.classList.contains('hidden'))modal.classList.add('hidden');
  });
  return modal;
 };
 const renderCampaignVariantPreviewModal=(payload={})=>{
  const modal=ensureCampaignVariantLabModal();
  const body=modal.querySelector('#campaignVariantLabBody');
  const meta=modal.querySelector('#campaignVariantLabMeta');
  const launchBtn=modal.querySelector('#campaignVariantLabLaunchBtn');
  const variants=Array.isArray(payload?.variants)?payload.variants:[];
  if(body instanceof HTMLElement){
   body.innerHTML=!variants.length
    ?'<p class="empty">No creative variants generated yet.</p>'
    :`<div class="campaign-variant-lab-summary">
       <article class="campaign-variant-lab-stat"><span>Source</span><strong>${esc(payload?.source_campaign_title||'-')}</strong></article>
       <article class="campaign-variant-lab-stat"><span>Pack Size</span><strong>${esc(String(variants.length))} variants</strong></article>
       <article class="campaign-variant-lab-stat"><span>Budget Each</span><strong>${esc(inr(payload?.recommended_budget_each||0))}</strong></article>
       <article class="campaign-variant-lab-stat"><span>Total Reserve</span><strong>${esc(inr(payload?.recommended_total_budget||0))}</strong></article>
      </div>
      <div class="campaign-variant-lab-grid">${variants.map((variant)=>{
       const creativePayload=asObjectRecord(variant?.creative_payload);
       const targetUrl=String(variant?.target_url||'').trim();
       const preview=renderCustomAdPreviewCard({
        platform:'WEB',
        placement:customAdSelectionToken(
         normalizeCustomAdFormat(creativePayload.primary_format||creativePayload.ad_format||'DISPLAY'),
         normalizeCustomLayoutKey(creativePayload.layout||'STANDARD'),
         normalizeCustomBuilderMode(creativePayload.builder_mode||'RECOMMENDED')
        ),
        display_preferences:creativePayload,
        headline:String(variant?.headline||'').trim(),
        secondaryTitle:String(variant?.secondary_title||'').trim(),
        description:String(variant?.description||'').trim(),
        ctaLabel:String(variant?.cta_label||'').trim(),
        brandName:String(creativePayload.brand_name||payload?.source_campaign_title||'').trim(),
        sponsorLabel:'Sponsored',
        targetUrl,
        theme:String(variant?.preview_theme||creativePayload.preview_theme||'ocean').trim(),
        imageUrl:normalizeLocalAssetUrl(String(variant?.image_url||'')),
        assetMode:normalizeCampaignAssetMode(creativePayload.asset_mode),
        assetKind:String(creativePayload.media_type||detectCreativeAssetKindFromUrl(String(variant?.image_url||''))).trim().toUpperCase(),
        editable:false,
       });
       return `<article class="campaign-variant-lab-item">
        <div class="campaign-variant-lab-item-head"><strong>Variant ${esc(variant?.slot||'-')}</strong><span>${esc(variant?.label||'Creative angle')}</span></div>
        <div class="campaign-variant-lab-preview">${preview}</div>
        <div class="campaign-variant-lab-copy">
         <p><strong>${esc(variant?.strategy||variant?.label||'Variant')}</strong></p>
         <p class="muted">${esc(String(variant?.headline||'').trim()||'Preview ready')}</p>
        </div>
       </article>`;
      }).join('')}</div>`;
  }
  if(meta instanceof HTMLElement)meta.textContent=`Ready to launch ${variants.length||0} AI-generated variants. Recommended reserve ${inr(payload?.recommended_total_budget||0)}.`;
  if(launchBtn instanceof HTMLButtonElement){
   launchBtn.disabled=!variants.length;
   launchBtn.dataset.campaignId=String(payload?.source_campaign_id||'').trim();
   launchBtn.dataset.variantCount=String(variants.length||0);
  }
  modal.classList.remove('hidden');
 };
 const previewCampaignVariantPack=async(campaignId)=>{
  const modal=ensureCampaignVariantLabModal();
  const body=modal.querySelector('#campaignVariantLabBody');
  if(body instanceof HTMLElement)body.innerHTML=DOMPurify.sanitize('<p class="muted">Generating AI creative variants...</p>');
  modal.classList.remove('hidden');
  const payload=extractData(await request(`/api/campaigns/${encodeURIComponent(campaignId)}/creative-variants/preview`,{method:'POST',body:{count:3}}));
  renderCampaignVariantPreviewModal(payload);
 };
 const launchCampaignVariantPack=async(campaignId,count=3)=>{
  const payload=extractData(await request(`/api/campaigns/${encodeURIComponent(campaignId)}/creative-variants/launch`,{method:'POST',body:{count}}));
  await loadCampaigns();
  renderCampaigns();
  toast(`${Number(payload?.created_count||0)} creative variants launched.`);
  const modal=document.getElementById('campaignVariantLabModal');
  if(modal instanceof HTMLElement)modal.classList.add('hidden');
 };
 const selectedCampaignPlatforms=()=>{
  const raw=String(campaignPlatformSelect instanceof HTMLSelectElement?campaignPlatformSelect.value:'WEB').trim().toUpperCase();
  if(raw==='ALL')return ['WEB','APP'];
  return [normalizePlatform(raw)];
 };
 const renderCampaignFundingStatus=(summary={})=>{
  if(summary&&typeof summary==='object'){
   state.payments={...state.payments,...summary};
  }
  const spendable=Math.max(0,Number(state.payments?.spendable_balance??0));
  const withdrawable=Math.max(0,Number(state.payments?.withdrawable_balance??0));
  const adCredit=Math.max(0,Number(state.payments?.ad_credit_balance??0));
  const defaultMethod=state.payments?.default_method;
  if(campaignFundingStatus instanceof HTMLElement){
   campaignFundingStatus.innerHTML=[
    '<p><strong>Launch funding</strong></p>',
    `<p class="muted">Spendable ${esc(inr(spendable))} | Withdrawable ${esc(inr(withdrawable))} | Ad credit ${esc(inr(adCredit))}</p>`,
    `<p class="subtle">${defaultMethod?`Default payout method saved: ${String(defaultMethod.type||'').replace(/_/g,' ')}`:'Campaign launches do not require a payout method, but a positive spendable balance is mandatory.'}</p>`,
   ].join('');
  }
  if(campaignFundingNote instanceof HTMLElement){
   campaignFundingNote.textContent=spendable>0
    ?'Campaign listing reserves spend from wallet and ad credit immediately after submission.'
    :'Current spendable balance is zero. Add funds from Payments before listing a live campaign.';
  }
 };
 const loadCampaignFundingStatus=async()=>{
  try{
   const summary=extractData(await request('/api/payments/summary'))||{};
   renderCampaignFundingStatus(summary);
   renderCampaignLaunchGuardrail();
  }catch(error){
   if(campaignFundingStatus instanceof HTMLElement){
    campaignFundingStatus.innerHTML=DOMPurify.sanitize('<p><strong>Launch funding</strong></p><p class="muted">Unable to load current payment summary. Open Payments and retry.</p>');
   }
  }
 };
 const renderCampaignLaunchGuardrail=()=>{
  const platforms=selectedCampaignPlatforms();
  const totalBudget=asFiniteNumber(campaignForm?.querySelector('input[name="budget"]')?.value);
  const spendable=Math.max(0,Number(state.payments?.spendable_balance??0));
  let message=String(campaignPlatformSelect instanceof HTMLSelectElement?campaignPlatformSelect.value:'WEB').trim().toUpperCase()==='ALL'
   ?'All platform mode is consolidated into one campaign listing so the full budget stays on a single launch.'
   :'This launch will create one campaign variant for the selected platform.';
  if(Number.isFinite(totalBudget)&&totalBudget>0){
   message+=spendable>=totalBudget
    ?` Spendable balance ${inr(spendable)} is currently enough for total budget ${inr(totalBudget)}.`
    :` Spendable balance ${inr(spendable)} is below total budget ${inr(totalBudget)}. Add funds or lower budget before launch.`;
  }
  setCampaignSubmissionStatus('Launch guardrail',message);
 };
const resetCampaignLocalPreview=()=>{
 if(campaignLocalPreviewObjectUrl&&typeof URL!=='undefined'&&typeof URL.revokeObjectURL==='function'){
  URL.revokeObjectURL(campaignLocalPreviewObjectUrl);
 }
 campaignLocalPreviewObjectUrl='';
 campaignLocalImagePreviewUrl='';
};
const setCampaignLocalPreviewFile=async(file)=>{
 resetCampaignLocalPreview();
 if(!(file instanceof File))return;
 const assetKind=detectCreativeAssetKindFromFile(file);
  if(typeof URL!=='undefined'&&typeof URL.createObjectURL==='function'){
   campaignLocalPreviewObjectUrl=URL.createObjectURL(file);
   campaignLocalImagePreviewUrl=campaignLocalPreviewObjectUrl;
   if(assetKind==='VIDEO')loadPreviewVideoFrame(campaignLocalPreviewObjectUrl).catch(()=>{});
   return;
  }
  if(typeof FileReader==='undefined')return;
  const dataUrl=await new Promise((resolve)=>{
   const reader=new FileReader();
   reader.onload=()=>resolve(String(reader.result||''));
   reader.onerror=()=>resolve('');
   reader.readAsDataURL(file);
  });
  campaignLocalImagePreviewUrl=String(dataUrl||'').trim();
  if(assetKind==='VIDEO'&&campaignLocalImagePreviewUrl)loadPreviewVideoFrame(campaignLocalImagePreviewUrl).catch(()=>{});
};
 const asFiniteNumber=(value)=>{const parsed=Number(value);return Number.isFinite(parsed)?parsed:NaN;};
 const isValidDateValue=(value)=>{const raw=String(value||'').trim();if(!raw)return false;const parsed=new Date(raw);return !Number.isNaN(parsed.getTime());};
 const selectedCampaignFormat=()=>{
  const checkedFormats=campaignFormatAccessInputs
   .filter((input)=>input instanceof HTMLInputElement&&input.checked)
   .map((input)=>normalizeCustomAdFormat(input.value));
  const primary=normalizeCustomAdFormat(campaignPrimaryFormatKey);
  if(checkedFormats.includes(primary))return primary;
  return checkedFormats[0]||'DISPLAY';
 };
 const selectedCampaignBuilderMode=()=> 'MANUAL';
 const selectedCampaignAssetMode=()=>{
  const selected=campaignAssetModeInputs.find((input)=>input instanceof HTMLInputElement&&input.checked);
  return normalizeCampaignAssetMode(selected instanceof HTMLInputElement?selected.value:'MEDIA');
 };
 const selectedCampaignLayout=()=>normalizeCustomLayoutKey(document.querySelector('input[name="campaign_layout_variant"]:checked')?.value||'');
  const selectedCampaignAccessFormats=()=>{
   const primaryFormat=selectedCampaignFormat();
   const selected=campaignFormatAccessInputs
    .filter((input)=>input instanceof HTMLInputElement&&input.checked)
    .map((input)=>normalizeCustomAdFormat(input.value));
  const enabled=normalizeCustomAdFormatList(selected,[primaryFormat]);
  if(!enabled.includes(primaryFormat))enabled.unshift(primaryFormat);
   return ['DISPLAY','IN_FEED','MULTIPLEX'].filter((key)=>enabled.includes(key));
  };
  const syncCampaignAccessInputs=(options={})=>{
   const forcePrimaryOnly=Boolean(options&&options.forcePrimaryOnly);
   let checkedCount=0;
   campaignFormatAccessInputs.forEach((input)=>{
    if(!(input instanceof HTMLInputElement))return;
    const key=normalizeCustomAdFormat(input.value);
    if(forcePrimaryOnly)input.checked=key===normalizeCustomAdFormat(campaignPrimaryFormatKey);
    if(input.checked)checkedCount+=1;
   });
   if(!checkedCount){
    const fallbackKey=normalizeCustomAdFormat(campaignPrimaryFormatKey||'DISPLAY');
    const fallbackInput=campaignFormatAccessInputs.find((input)=>input instanceof HTMLInputElement&&normalizeCustomAdFormat(input.value)===fallbackKey)
     ||campaignFormatAccessInputs[0];
    if(fallbackInput instanceof HTMLInputElement){
     fallbackInput.checked=true;
     campaignPrimaryFormatKey=normalizeCustomAdFormat(fallbackInput.value);
    }
   }
   const firstChecked=campaignFormatAccessInputs.find((input)=>input instanceof HTMLInputElement&&input.checked);
   campaignPrimaryFormatKey=normalizeCustomAdFormat(firstChecked instanceof HTMLInputElement?firstChecked.value:campaignPrimaryFormatKey);
   if(campaignAccessHint instanceof HTMLElement)campaignAccessHint.textContent='Choose where this creative can run.';
  };
  const campaignPlacementOptionsByFormat={
  DISPLAY:[
   {value:'fixed_top',label:'Recommended placement'},
  ],
   IN_FEED:[
    {value:'scroll_inline',label:'Scroll-triggered feed slot'},
    {value:'article_inline',label:'Article inline placement'},
    {value:'story_stream',label:'Story or timeline placement'},
   ],
  MULTIPLEX:[
   {value:'grid_wall',label:'Shared multiplex grid'},
   {value:'discovery_cluster',label:'Discovery recommendation wall'},
   {value:'catalog_wall',label:'Catalog browsing wall'},
  ],
 };
 const campaignSizePresetsByFormat={
  DISPLAY:[
   {label:'300x250',note:'Balanced card',width:300,height:250},
   {label:'336x280',note:'High-detail card',width:336,height:280},
   {label:'728x90',note:'Leaderboard banner',width:728,height:90},
   {label:'300x600',note:'Sidebar or half-page',width:300,height:600},
   {label:'320x100',note:'Sticky-style mobile banner',width:320,height:100},
  ],
  IN_FEED:[
   {label:'320x320',note:'Mobile tile',width:320,height:320},
   {label:'400x300',note:'Editorial card',width:400,height:300},
   {label:'640x360',note:'Wide feed story',width:640,height:360},
   {label:'720x480',note:'Landscape story',width:720,height:480},
   {label:'640x320',note:'Article inline panel',width:640,height:320},
  ],
  MULTIPLEX:[
   {label:'300x250',note:'Compact tile',width:300,height:250},
   {label:'600x400',note:'Tile grid lead',width:600,height:400},
   {label:'728x360',note:'Wide recommendation wall',width:728,height:360},
   {label:'900x600',note:'Large discovery board',width:900,height:600},
   {label:'1200x600',note:'Catalog wall',width:1200,height:600},
  ],
 };
 const renderCampaignLayoutChoices=()=>{};
 const syncCampaignPlacementGoal=()=>{};
  const selectedCampaignPlacementGoal=()=>{
   const formatKey=selectedCampaignFormat();
   const options=campaignPlacementOptionsByFormat[formatKey]||campaignPlacementOptionsByFormat.DISPLAY;
   return options[0];
 };
 const campaignCreativeModeLabel=(mode)=>String(mode||'').toUpperCase()==='IMAGE_WITH_LINK'?'Image + Link':'Image Only';
 const campaignSurfaceRequirementLabel=(builder)=>builder&&builder.assetMode==='TEXT_ONLY'?'Text-only copy':'Creative asset';
const syncCampaignAssetMode=()=>{
 const assetMode=selectedCampaignAssetMode();
 const isTextOnly=assetMode==='TEXT_ONLY';
 const mediaFieldsDisabled=isTextOnly;
 campaignBuilderMediaOnlyFields.forEach((field)=>{
  if(!(field instanceof HTMLElement))return;
  field.hidden=isTextOnly;
  field.setAttribute('aria-hidden',isTextOnly?'true':'false');
 });
  if(campaignBuilderMediaFields instanceof HTMLElement){
   campaignBuilderMediaFields.hidden=mediaFieldsDisabled;
   campaignBuilderMediaFields.setAttribute('aria-hidden',mediaFieldsDisabled?'true':'false');
   campaignBuilderMediaFields.classList.toggle('is-disabled',mediaFieldsDisabled);
  }
  if(campaignBuilderTextOnlyNote instanceof HTMLElement)campaignBuilderTextOnlyNote.hidden=!isTextOnly;
  if(campaignImageInput instanceof HTMLInputElement)campaignImageInput.disabled=isTextOnly;
 if(campaignImageFileInput instanceof HTMLInputElement)campaignImageFileInput.disabled=isTextOnly;
 if(campaignBuilderMediaFit instanceof HTMLSelectElement)campaignBuilderMediaFit.disabled=isTextOnly;
 if(campaignBuilderContentBalance instanceof HTMLSelectElement)campaignBuilderContentBalance.disabled=isTextOnly;
 if(isTextOnly)resetCampaignAssetUploadState({preserveUploadedUrl:true});
 syncCampaignAssetUploadButton();
};
const buildCampaignDraftSnapshot=()=>{
 if(!(campaignForm instanceof HTMLFormElement))return null;
 const values={
  title:String(campaignForm.querySelector('input[name="title"]')?.value||'').trim(),
  description:String(campaignForm.querySelector('textarea[name="description"]')?.value||'').trim(),
  platform:String(campaignPlatformSelect instanceof HTMLSelectElement?campaignPlatformSelect.value:'WEB').trim(),
  category:String(campaignCategorySelect instanceof HTMLSelectElement?campaignCategorySelect.value:'GENERAL').trim(),
  device_target:String(campaignForm.querySelector('select[name="device_target"]')?.value||'ALL').trim(),
  budget:String(campaignForm.querySelector('input[name="budget"]')?.value||'').trim(),
  bid_amount:String(campaignForm.querySelector('input[name="bid_amount"]')?.value||'').trim(),
  billing_model:String(campaignForm.querySelector('select[name="billing_model"]')?.value||'CPM').trim(),
  expected_ctr:String(campaignForm.querySelector('input[name="expected_ctr"]')?.value||'').trim(),
  schedule_mode:String(campaignScheduleMode instanceof HTMLSelectElement?campaignScheduleMode.value:'ONE_TIME').trim(),
  start_date:String(campaignForm.querySelector('input[name="start_date"]')?.value||'').trim(),
  end_date:String(campaignForm.querySelector('input[name="end_date"]')?.value||'').trim(),
  daily_impression_cap:String(campaignForm.querySelector('input[name="daily_impression_cap"]')?.value||'').trim(),
  accept_campaign_policy:String(campaignForm.querySelector('select[name="accept_campaign_policy"]')?.value||'').trim(),
  asset_mode:selectedCampaignAssetMode(),
  creative_mode:String(campaignCreativeMode instanceof HTMLSelectElement?campaignCreativeMode.value:'IMAGE_ONLY').trim(),
  image_url:String(campaignImageInput instanceof HTMLInputElement?campaignImageInput.value:'').trim(),
  target_url:String(campaignTargetInput instanceof HTMLInputElement?campaignTargetInput.value:'').trim(),
  width:String(campaignBuilderWidth instanceof HTMLInputElement?campaignBuilderWidth.value:'').trim(),
  height:String(campaignBuilderHeight instanceof HTMLInputElement?campaignBuilderHeight.value:'').trim(),
  headline:String(campaignBuilderHeadline instanceof HTMLInputElement?campaignBuilderHeadline.value:'').trim(),
  secondary_title:String(campaignBuilderSecondaryTitle instanceof HTMLInputElement?campaignBuilderSecondaryTitle.value:'').trim(),
  builder_description:String(campaignBuilderDescription instanceof HTMLTextAreaElement?campaignBuilderDescription.value:'').trim(),
  cta_label:String(campaignBuilderCta instanceof HTMLInputElement?campaignBuilderCta.value:'').trim(),
  theme:String(campaignBuilderTheme instanceof HTMLSelectElement?campaignBuilderTheme.value:'sunrise').trim(),
  text_position:String(campaignBuilderTextPosition instanceof HTMLSelectElement?campaignBuilderTextPosition.value:'AUTO').trim(),
  media_fit:String(campaignBuilderMediaFit instanceof HTMLSelectElement?campaignBuilderMediaFit.value:'AUTO').trim(),
  content_balance:String(campaignBuilderContentBalance instanceof HTMLSelectElement?campaignBuilderContentBalance.value:'AUTO').trim(),
  primary_format:normalizeCustomAdFormat(campaignPrimaryFormatKey||selectedCampaignFormat()||'DISPLAY'),
  access_formats:selectedCampaignAccessFormats(),
  layout:selectedCampaignLayout(),
  geo_targets:campaignGeoTargets instanceof HTMLSelectElement?Array.from(campaignGeoTargets.selectedOptions).map((option)=>String(option.value||'').trim().toUpperCase()).filter(Boolean):[],
 };
 const hasContent=Object.entries(values).some(([key,value])=>{
  if(key==='platform'||key==='category'||key==='device_target'||key==='billing_model'||key==='schedule_mode'||key==='creative_mode'||key==='asset_mode'||key==='theme'||key==='text_position'||key==='media_fit'||key==='content_balance'||key==='primary_format')return false;
  if(Array.isArray(value))return value.length>0;
  return String(value||'').trim().length>0;
 });
 if(!hasContent)return null;
 return {version:2,saved_at:new Date().toISOString(),values};
};
const persistCampaignDraft=()=>{
 const snapshot=buildCampaignDraftSnapshot();
 try{
  if(!snapshot){
   window.localStorage.removeItem(campaignDraftStorageKey());
   return;
  }
  window.localStorage.setItem(campaignDraftStorageKey(),JSON.stringify(snapshot));
 }catch{}
};
const clearCampaignDraft=()=>{
 if(campaignDraftSaveTimer){
  window.clearTimeout(campaignDraftSaveTimer);
  campaignDraftSaveTimer=0;
 }
 try{window.localStorage.removeItem(campaignDraftStorageKey());}catch{}
};
const restoreCampaignDraft=()=>{
 if(!(campaignForm instanceof HTMLFormElement))return false;
 const snapshot=parseJSON(window.localStorage.getItem(campaignDraftStorageKey())||'null',null);
 const values=snapshot&&typeof snapshot==='object'&&snapshot.values&&typeof snapshot.values==='object'?snapshot.values:null;
 if(!values)return false;
 const setValue=(node,nextValue)=>{
  if(node instanceof HTMLInputElement||node instanceof HTMLTextAreaElement||node instanceof HTMLSelectElement)node.value=String(nextValue||'');
 };
 setValue(campaignForm.querySelector('input[name="title"]'),values.title);
 setValue(campaignForm.querySelector('textarea[name="description"]'),values.description);
 setValue(campaignPlatformSelect,values.platform||'WEB');
 setValue(campaignCategorySelect,values.category||'GENERAL');
 setValue(campaignForm.querySelector('select[name="device_target"]'),values.device_target||'ALL');
 setValue(campaignForm.querySelector('input[name="budget"]'),values.budget);
 setValue(campaignForm.querySelector('input[name="bid_amount"]'),values.bid_amount);
 setValue(campaignForm.querySelector('select[name="billing_model"]'),values.billing_model||'CPM');
 setValue(campaignForm.querySelector('input[name="expected_ctr"]'),values.expected_ctr);
 setValue(campaignScheduleMode,values.schedule_mode||'ONE_TIME');
 setValue(campaignForm.querySelector('input[name="start_date"]'),values.start_date);
 setValue(campaignForm.querySelector('input[name="end_date"]'),values.end_date);
 setValue(campaignForm.querySelector('input[name="daily_impression_cap"]'),values.daily_impression_cap);
 setValue(campaignForm.querySelector('select[name="accept_campaign_policy"]'),values.accept_campaign_policy);
 setValue(campaignCreativeMode,values.creative_mode||'IMAGE_ONLY');
 setValue(campaignImageInput,values.image_url);
 setValue(campaignTargetInput,values.target_url);
 setValue(campaignBuilderWidth,values.width);
 setValue(campaignBuilderHeight,values.height);
 setValue(campaignBuilderHeadline,values.headline);
 setValue(campaignBuilderSecondaryTitle,values.secondary_title);
 setValue(campaignBuilderDescription,values.builder_description);
 setValue(campaignBuilderCta,values.cta_label);
 setValue(campaignBuilderTheme,values.theme||'sunrise');
 setValue(campaignBuilderTextPosition,values.text_position||'AUTO');
 setValue(campaignBuilderMediaFit,values.media_fit||'AUTO');
 setValue(campaignBuilderContentBalance,values.content_balance||'AUTO');
 campaignPrimaryFormatKey=normalizeCustomAdFormat(values.primary_format||'DISPLAY');
 const accessFormats=normalizeCustomAdFormatList(Array.isArray(values.access_formats)?values.access_formats:[],[campaignPrimaryFormatKey]);
 campaignFormatAccessInputs.forEach((input)=>{
  if(!(input instanceof HTMLInputElement))return;
  input.checked=accessFormats.includes(normalizeCustomAdFormat(input.value));
 });
 syncCampaignAccessInputs();
 const assetMode=normalizeCampaignAssetMode(values.asset_mode);
 campaignAssetModeInputs.forEach((input)=>{
  if(!(input instanceof HTMLInputElement))return;
  input.checked=normalizeCampaignAssetMode(input.value)===assetMode;
 });
 renderCampaignLayoutChoices();
 const desiredLayout=normalizeCustomLayoutKey(values.layout||'');
 if(desiredLayout){
  const layoutInput=Array.from(document.querySelectorAll('input[name="campaign_layout_variant"]')).find((input)=>input instanceof HTMLInputElement&&normalizeCustomLayoutKey(input.value)===desiredLayout);
  if(layoutInput instanceof HTMLInputElement)layoutInput.checked=true;
 }
 if(campaignGeoTargets instanceof HTMLSelectElement){
  const selectedGeo=new Set(Array.isArray(values.geo_targets)?values.geo_targets.map((code)=>String(code||'').trim().toUpperCase()).filter(Boolean):[]);
  Array.from(campaignGeoTargets.options).forEach((option)=>{option.selected=selectedGeo.has(String(option.value||'').trim().toUpperCase());});
 }
 resetCampaignAssetUploadState({preserveUploadedUrl:Boolean(String(values.image_url||'').trim())});
 campaignAssetUploadedUrl=String(values.image_url||'').trim();
 syncCampaignAssetMode();
 syncCampaignTarget();
 syncCampaignSchedule();
 campaignBrokenImageUrls.delete(String(values.image_url||'').trim());
 lastCampaignImageErrorUrl='';
 return true;
};
const campaignBuilderState=()=>{
  const formatKey=selectedCampaignFormat();
  const mode=selectedCampaignBuilderMode();
  const assetMode=selectedCampaignAssetMode();
  const accessFormats=selectedCampaignAccessFormats();
  const layout=customAdLayoutConfig(formatKey,selectedCampaignLayout()||customAdFormatConfig(formatKey).defaultLayout);
  const platform=normalizePlatform(campaignPlatformSelect instanceof HTMLSelectElement?campaignPlatformSelect.value:'WEB');
  const creativeMode=String(campaignCreativeMode instanceof HTMLSelectElement?campaignCreativeMode.value:'IMAGE_ONLY').trim().toUpperCase()==='IMAGE_WITH_LINK'?'IMAGE_WITH_LINK':'IMAGE_ONLY';
  const titleFallback=String(campaignForm?.querySelector('input[name="title"]')?.value||'').trim();
  const descriptionFallback=String(campaignForm?.querySelector('textarea[name="description"]')?.value||'').trim();
  const imageUrl=normalizeLocalAssetUrl(campaignImageInput instanceof HTMLInputElement?campaignImageInput.value:'');
  const targetUrl=String(campaignTargetInput instanceof HTMLInputElement?campaignTargetInput.value:'').trim();
  const localFile=campaignImageFileInput instanceof HTMLInputElement&&campaignImageFileInput.files&&campaignImageFileInput.files[0]?campaignImageFileInput.files[0]:null;
  const hasLocalImageFile=Boolean(localFile);
  const previewCandidate=hasLocalImageFile&&campaignLocalImagePreviewUrl?campaignLocalImagePreviewUrl:imageUrl;
  const rawPreviewImageUrl=String(previewCandidate||'').trim();
  const previewImageUrl=assetMode==='TEXT_ONLY'?'':(campaignBrokenImageUrls.has(rawPreviewImageUrl)?'':rawPreviewImageUrl);
  const assetKind=assetMode==='TEXT_ONLY'?'TEXT_ONLY':(hasLocalImageFile?detectCreativeAssetKindFromFile(localFile):detectCreativeAssetKindFromUrl(previewImageUrl||imageUrl));
  const assetMeta=creativeAssetMeta(assetKind);
  const headlineInput=String(campaignBuilderHeadline instanceof HTMLInputElement?campaignBuilderHeadline.value:'').trim();
  const descriptionInput=String(campaignBuilderDescription instanceof HTMLTextAreaElement?campaignBuilderDescription.value:'').trim();
  const headline=String(headlineInput||(assetMode==='TEXT_ONLY'?titleFallback:'')||'').trim();
  const description=String(descriptionInput||(assetMode==='TEXT_ONLY'?descriptionFallback:'')||'').trim();
  const brandName='';
  const sponsorLabel='Sponsored';
  const secondaryTitle=String(campaignBuilderSecondaryTitle instanceof HTMLInputElement?campaignBuilderSecondaryTitle.value:'').trim();
  const ctaLabel=String(campaignBuilderCta instanceof HTMLInputElement?campaignBuilderCta.value:'').trim();
  const renderText=assetMode==='TEXT_ONLY'||Boolean(headline||secondaryTitle||description||ctaLabel||brandName);
  const hasTextContent=Boolean(headline||secondaryTitle||description||ctaLabel||brandName);
  const theme=String(campaignBuilderTheme instanceof HTMLSelectElement?campaignBuilderTheme.value:'sunrise').trim()||'sunrise';
  const placementGoalOption=selectedCampaignPlacementGoal();
  const placementGoal=String(placementGoalOption?.value||customAdFormatConfig(formatKey).recommendedPlacement).trim();
  const placementGoalLabel=String(placementGoalOption?.label||placementGoal).trim();
  const accessFormatLabels=accessFormats.map((key)=>customAdFormatConfig(key).label);
  const accessSummary=accessFormatLabels.join(' + ');
  const customSize=resolveCustomAdSize(campaignBuilderWidth instanceof HTMLInputElement?campaignBuilderWidth.value:'',campaignBuilderHeight instanceof HTMLInputElement?campaignBuilderHeight.value:'');
  const selectionToken=customAdSelectionToken(formatKey,layout.key,mode);
  const size=customSize?.label||inferCampaignAdSize(platform,creativeMode,formatKey,layout.key);
  const baseDimensions=resolvePreviewBaseDimensions(formatKey,customSize,size);
  const recommendedProfile=recommendPreviewDesignProfile({formatKey,width:baseDimensions.width,height:baseDimensions.height});
  const rawTextPosition=String(campaignBuilderTextPosition instanceof HTMLSelectElement?campaignBuilderTextPosition.value:'AUTO').trim().toUpperCase();
  const textPosition=rawTextPosition==='AUTO'?recommendedProfile.textPosition:normalizePreviewTextPosition(rawTextPosition,formatKey,layout.key);
  const contentWidth=formatKey==='MULTIPLEX'?'FULL':'FIT';
  const rawMediaFit=String(campaignBuilderMediaFit instanceof HTMLSelectElement?campaignBuilderMediaFit.value:'AUTO').trim().toUpperCase();
  const mediaFit=assetMode==='TEXT_ONLY'?'CONTAIN':(creativeMode==='IMAGE_ONLY'||!renderText?'CONTAIN':(rawMediaFit==='AUTO'?recommendedProfile.mediaFit:normalizePreviewMediaFit(rawMediaFit)));
  const contentBalance=normalizePreviewContentBalance(campaignBuilderContentBalance instanceof HTMLSelectElement?campaignBuilderContentBalance.value:'AUTO');
  const blockMetrics=resolvePreviewBlockMetrics({formatKey,width:baseDimensions.width,height:baseDimensions.height,textPosition,contentBalance});
  const lockedCanvasWidth=Math.max(260,baseDimensions.width);
  const cardStyle=assetMode==='TEXT_ONLY'?'SEARCH_CLASSIC':layout.key.toLowerCase();
  const creativePayload={
   ad_format:formatKey,
   primary_format:formatKey,
   enabled_formats:accessFormats,
   builder_mode:mode,
   asset_mode:assetMode,
   creative_mode:creativeMode,
   media_type:assetMode==='TEXT_ONLY'?'IMAGE':assetMeta.key,
   asset_pricing_tier:assetMeta.pricingTier,
   asset_file_name:assetMode==='TEXT_ONLY'?undefined:(localFile instanceof File?String(localFile.name||'').trim()||undefined:undefined),
   layout:layout.key,
   card_style:cardStyle,
   brand_name:brandName,
   sponsor_label:sponsorLabel,
   template_lock:true,
   lock_render_mode:'POSTER_SCALE',
   locked_canvas_width:lockedCanvasWidth,
   locked_template:{
    version:'preview-lock-v2',
    format_key:formatKey,
    layout_key:layout.key,
    size_label:size,
    locked_canvas_width:lockedCanvasWidth,
    custom_width:customSize?.width||undefined,
    custom_height:customSize?.height||undefined,
    sponsor_label:sponsorLabel,
    brand_name:brandName||undefined,
    card_style:cardStyle,
    asset_mode:assetMode,
    headline:renderText&&headline?headline:undefined,
    secondary_title:renderText&&secondaryTitle?secondaryTitle:undefined,
    description:renderText&&description?description:undefined,
    cta_label:renderText&&ctaLabel?ctaLabel:undefined,
    render_text:renderText,
    text_position:textPosition,
    media_fit:mediaFit,
    preview_theme:theme,
    font_stack:'-apple-system,BlinkMacSystemFont,\"Segoe UI\",Arial,sans-serif'
   },
   render_text:renderText,
   headline:renderText?headline:'',
   secondary_title:renderText?secondaryTitle:'',
   description:renderText?description:'',
   cta_label:renderText?ctaLabel:'',
   preview_theme:theme,
   multi_placement_mode:accessFormats.length>1,
   recommended_placement:placementGoal||customAdFormatConfig(formatKey).recommendedPlacement,
   placement_hint:placementGoalLabel||customAdFormatConfig(formatKey).recommendedPlacement,
   custom_width:customSize?.width||undefined,
   custom_height:customSize?.height||undefined,
   text_position:textPosition,
   content_width:contentWidth,
   media_fit:mediaFit,
   content_balance:contentBalance,
   format_notes:`Preview: ${customAdFormatConfig(formatKey).label} / Access: ${accessSummary} / Position: ${placementGoalLabel}`,
  };
  const meta=customAdExperienceMeta({platform,placement:selectionToken,display_preferences:creativePayload});
  return {
   formatKey,
   mode,
   layout,
   platform,
   assetMode,
   creativeMode,
   creativeModeLabel:assetMode==='TEXT_ONLY'?(creativeMode==='IMAGE_WITH_LINK'?'Text + Link':'Text Only'):campaignCreativeModeLabel(creativeMode),
   assetKind:assetMeta.key,
   assetLabel:assetMeta.label,
   assetPricingLabel:assetMeta.pricingLabel,
   assetUploadLimitLabel:assetMeta.uploadLimitLabel,
   imageUrl,
   previewImageUrl,
   targetUrl,
   hasLocalImageFile,
   hasImageAsset:Boolean(previewImageUrl||hasLocalImageFile),
   hasTextContent,
   hasCreativeSurface:assetMode==='TEXT_ONLY'?hasTextContent:Boolean(previewImageUrl||hasLocalImageFile),
   headline,
   headlineInput,
   description,
   descriptionInput,
   titleFallback,
   brandName,
   sponsorLabel,
   secondaryTitle,
   ctaLabel,
   theme,
   accessFormats,
   accessFormatLabels,
   accessSummary,
   placementGoal,
   placementGoalLabel,
   customSize,
   blockMetrics,
   baseDimensions,
   recommendedProfile,
   textPosition,
   contentWidth,
   mediaFit,
   contentBalance,
   size,
   selectionToken,
   creativePayload,
   meta,
  };
 };
  const campaignBuilderControlMap={
   headline:campaignBuilderHeadline,
   secondary:campaignBuilderSecondaryTitle,
   description:campaignBuilderDescription,
   cta:campaignBuilderCta,
  };
  const normalizePreviewEditorValue=(field,rawValue)=>{
   const value=String(rawValue||'').replace(/\u00a0/g,' ');
   const compact=field==='description'?value.replace(/\r/g,'').trim():value.replace(/\s+/g,' ').trim();
  const maxLengthMap={headline:200,secondary:200,description:500,cta:40};
   const limit=Number(maxLengthMap[field]||0);
   return limit>0?compact.slice(0,limit):compact;
  };
  const syncPreviewEditorField=(field,rawValue)=>{
   const control=campaignBuilderControlMap[field];
   const nextValue=normalizePreviewEditorValue(field,rawValue);
   if(control instanceof HTMLInputElement||control instanceof HTMLTextAreaElement)control.value=nextValue;
  };
  const setCampaignEditorOpen=(open,step=currentCampaignEditorStep)=>{
   if(!(campaignBuilderEditor instanceof HTMLElement))return;
   if(campaignBuilderEditor.parentElement!==document.body)document.body.appendChild(campaignBuilderEditor);
   if(open){
    setCampaignEditorStep(step);
    campaignBuilderEditor.hidden=false;
    campaignBuilderEditor.setAttribute('aria-hidden','false');
    document.body.classList.add('campaign-editor-open');
    return;
   }
   campaignBuilderEditor.hidden=true;
   campaignBuilderEditor.setAttribute('aria-hidden','true');
   document.body.classList.remove('campaign-editor-open');
  };
  const bindCampaignEditorPreview=()=>{
   const previewRoots=campaignEditorPreviewTargets.filter((node)=>node instanceof HTMLElement);
   if(!previewRoots.length)return;
   previewRoots.forEach((previewRoot)=>{
    previewRoot.querySelectorAll('[data-preview-edit]').forEach((node)=>{
     if(!(node instanceof HTMLElement))return;
     const field=String(node.dataset.previewEdit||'').trim();
     if(!field)return;
     const singleLine=node.dataset.previewSingleline==='1';
     node.addEventListener('keydown',(event)=>{
      if(singleLine&&event.key==='Enter')event.preventDefault();
     });
     node.addEventListener('input',()=>syncPreviewEditorField(field,node.textContent||''));
     node.addEventListener('blur',()=>{syncPreviewEditorField(field,node.textContent||'');renderCampaignBuilder();renderCampaignProgress();});
    });
   previewRoot.querySelectorAll('[data-preview-action]').forEach((node)=>{
     if(!(node instanceof HTMLElement))return;
    node.addEventListener('click',(event)=>{
      event.preventDefault();
      event.stopPropagation();
     const action=String(node.dataset.previewAction||'').trim();
     if(action==='focus-image-url'&&campaignImageInput instanceof HTMLInputElement){
      campaignImageInput.focus();
      campaignImageInput.select();
      return;
     }
     if(action==='upload-image'&&campaignImageFileInput instanceof HTMLInputElement){
      campaignImageFileInput.click();
     }
    });
    if(node.dataset.previewAction==='focus-image-url'){
     node.addEventListener('keydown',(event)=>{
      if(event.key==='Enter'||event.key===' '){
       event.preventDefault();
       if(campaignImageInput instanceof HTMLInputElement){
        campaignImageInput.focus();
        campaignImageInput.select();
       }
      }
     });
     }
    });
    previewRoot.querySelectorAll('[data-preview-video-frame-url]').forEach((node)=>hydratePreviewVideoFrame(node));
    previewRoot.querySelectorAll('img[data-preview-image-url]').forEach((node)=>{
     const failedUrl=String((node instanceof HTMLImageElement?node.dataset.previewImageUrl:'')||'').trim();
     if(!failedUrl)return;
     if(node.dataset.boundPreviewImage==='1')return;
     node.dataset.boundPreviewImage='1';
     node.addEventListener('error',()=>{
      campaignBrokenImageUrls.add(failedUrl);
      if(lastCampaignImageErrorUrl!==failedUrl){
       lastCampaignImageErrorUrl=failedUrl;
       toast('Creative asset URL is not reachable. Please upload again or paste a valid image, GIF, or video URL.');
      }
      renderCampaignBuilder();
      renderCampaignProgress();
     });
    });
   });
  };
  let currentCampaignEditorStep=1;
  const syncCampaignEditorStep=()=>{
  const stepLabelMap={
    1:'Step 1 of 2',
    2:'Step 2 of 2',
   };
   const showPreview=currentCampaignEditorStep===2;
   campaignEditorStepPages.forEach((pageNode)=>{
    if(!(pageNode instanceof HTMLElement))return;
    const stepNumber=Number(pageNode.dataset.campaignEditorPage||0);
    pageNode.hidden=stepNumber!==currentCampaignEditorStep;
   });
   if(campaignEditorStage instanceof HTMLElement)campaignEditorStage.hidden=!showPreview;
   if(campaignEditorBody instanceof HTMLElement)campaignEditorBody.classList.toggle('is-stage-hidden',!showPreview);
   campaignEditorStepPills.forEach((pillNode)=>{
    if(!(pillNode instanceof HTMLElement))return;
    pillNode.classList.toggle('is-active',Number(pillNode.dataset.editorStepPill||0)===currentCampaignEditorStep);
   });
   if(campaignEditorFooterNote instanceof HTMLElement)campaignEditorFooterNote.textContent=stepLabelMap[currentCampaignEditorStep]||stepLabelMap[1];
   if(campaignEditorBackBtn instanceof HTMLButtonElement)campaignEditorBackBtn.hidden=currentCampaignEditorStep===1;
   if(campaignEditorNextBtn instanceof HTMLButtonElement)campaignEditorNextBtn.hidden=currentCampaignEditorStep===2;
   if(campaignBuilderEditorDoneBtn instanceof HTMLButtonElement)campaignBuilderEditorDoneBtn.hidden=currentCampaignEditorStep!==2;
  };
  const validateCampaignEditorStep=(step)=>{
   const builder=campaignBuilderState();
   if(step===1){
    if(builder.assetMode!=='TEXT_ONLY'&&!builder.hasImageAsset){
     toast('Add an image, GIF, or video URL, or upload a creative asset first.');
     return false;
    }
    if(builder.creativeMode==='IMAGE_WITH_LINK'&&!builder.targetUrl){
     toast('Add target URL for link-enabled creative.');
     return false;
    }
   }
   return true;
  };
  const setCampaignEditorStep=(step)=>{
   currentCampaignEditorStep=Math.max(1,Math.min(2,Number(step)||1));
   syncCampaignEditorStep();
  };
  const renderCampaignSizePresets=(builder)=>{
   if(!(campaignQuickSizePresets instanceof HTMLElement))return;
   const presetOptions=[{label:'Auto',note:'Use format default',value:'AUTO'},...(campaignSizePresetsByFormat[builder.formatKey]||[]).map((preset)=>({...preset,value:`${preset.width}x${preset.height}`}))];
   const currentPresetValue=builder.customSize?`${builder.customSize.width}x${builder.customSize.height}`:'AUTO';
   campaignQuickSizePresets.innerHTML=presetOptions.map((preset)=>{
    const isActive=preset.value===currentPresetValue;
    return `<button type="button" class="campaign-size-preset${isActive?' is-active':''}" data-size-preset="${esc(preset.value)}"><strong>${esc(preset.label)}</strong><span>${esc(preset.note)}</span></button>`;
   }).join('');
  };
  const applyCampaignResponsiveTemplate=(presetSize=null)=>{
   const builder=campaignBuilderState();
   const fallbackBase=resolvePreviewBaseDimensions(
    builder.formatKey,
    null,
    inferCampaignAdSize(builder.platform,builder.creativeMode,builder.formatKey,builder.layout.key)
   );
  const width=presetSize&&Number.isFinite(Number(presetSize.width))?Number(presetSize.width):fallbackBase.width;
  const height=presetSize&&Number.isFinite(Number(presetSize.height))?Number(presetSize.height):fallbackBase.height;
  if(campaignBuilderWidth instanceof HTMLInputElement)campaignBuilderWidth.value=presetSize?String(Math.round(width)):'';
  if(campaignBuilderHeight instanceof HTMLInputElement)campaignBuilderHeight.value=presetSize?String(Math.round(height)):'';
  if(campaignBuilderTextPosition instanceof HTMLSelectElement)campaignBuilderTextPosition.value='AUTO';
  if(campaignBuilderMediaFit instanceof HTMLSelectElement)campaignBuilderMediaFit.value='AUTO';
  if(campaignBuilderContentBalance instanceof HTMLSelectElement)campaignBuilderContentBalance.value='AUTO';
  };
  const renderCampaignBuilder=()=>{
   renderCampaignLayoutChoices();
   syncCampaignPlacementGoal();
   syncCampaignAssetMode();
   const builder=campaignBuilderState();
  if(campaignBuilderSummary instanceof HTMLElement)campaignBuilderSummary.innerHTML=DOMPurify.sanitize(`<p><strong>${esc(builder.meta.formatLabel)} preview</strong></p><p class="muted">${esc(builder.accessSummary)} | ${esc(builder.size)} | ${esc(builder.creativeModeLabel)} | ${esc(builder.assetLabel)}</p><p class="subtle">${esc(builder.assetPricingLabel)} | Upload limit ${esc(builder.assetUploadLimitLabel)}</p>`);
 if(campaignRecommendedNote instanceof HTMLElement)campaignRecommendedNote.textContent=builder.assetMode==='TEXT_ONLY'?(builder.hasTextContent?'Search-style text ad is ready for layout and live preview.':'Text-only mode is active. Add headline, description, or CTA in the layout step to generate the search-style card.'):builder.hasImageAsset?'Ready for layout and live preview. Templates auto-balance your creative asset and text for you.':'Upload an image, GIF, or video first, then continue in the editor.';
   if(campaignBuilderMetricFormat instanceof HTMLElement)campaignBuilderMetricFormat.textContent=builder.meta.formatLabel;
   if(campaignBuilderMetricAccess instanceof HTMLElement)campaignBuilderMetricAccess.textContent=builder.accessSummary;
   if(campaignBuilderMetricAsset instanceof HTMLElement)campaignBuilderMetricAsset.textContent=builder.assetMode==='TEXT_ONLY'?(builder.hasTextContent?(builder.creativeMode==='IMAGE_WITH_LINK'?'Search-style text ad + Link ready':'Search-style text ad ready'):'Awaiting text-only copy'):builder.hasImageAsset?(builder.creativeMode==='IMAGE_WITH_LINK'?`${builder.assetLabel} + Link ready`:`${builder.assetLabel} ready`):'Awaiting asset';
   if(campaignBuilderMetricLayout instanceof HTMLElement)campaignBuilderMetricLayout.textContent=builder.assetMode==='TEXT_ONLY'?`${builder.size} | Text-first layout`:`${builder.size} | ${formatPreviewTextPositionLabel(builder.textPosition)}`;
 let assetStatusText=builder.assetMode==='TEXT_ONLY'
  ?(builder.hasTextContent?(builder.creativeMode==='IMAGE_WITH_LINK'&&builder.targetUrl?'Search-style copy and target URL ready.':'Search-style text copy ready for preview.'):'Text-only mode active. Add headline, description, or CTA in the layout step.')
  :builder.hasImageAsset
   ?(builder.creativeMode==='IMAGE_WITH_LINK'&&builder.targetUrl?`${builder.assetLabel} and target URL ready.`:`${builder.assetLabel} ready.`)
   :'Add an image, GIF, or video URL, upload a file, or switch to text-only post.';
 if(builder.assetMode!=='TEXT_ONLY'){
  if(campaignAssetUploadStatus==='UPLOADING'){
   assetStatusText=`Uploading ${String(builder.assetLabel||'asset').toLowerCase()} in background. The durable asset URL will be filled automatically.`;
  }else if(campaignAssetUploadStatus==='SUCCESS'&&campaignAssetUploadedUrl){
   assetStatusText=`${builder.assetLabel} auto-uploaded and saved safely.${builder.creativeMode==='IMAGE_WITH_LINK'&&builder.targetUrl?' Target URL ready.':''}`;
  }else if(campaignAssetUploadStatus==='ERROR'){
   assetStatusText=`Auto-upload failed. ${campaignAssetUploadError||'Use Upload Asset to retry or paste a valid public URL.'}`;
  }
 }
 if(campaignBuilderAssetStatus instanceof HTMLElement)campaignBuilderAssetStatus.textContent=assetStatusText;
if(campaignSelectedAdSizeHint instanceof HTMLElement)campaignSelectedAdSizeHint.textContent=`Creative: ${builder.accessSummary} | ${builder.size} | ${builder.creativeModeLabel} | ${builder.assetLabel} | Template auto-fit active`;
  renderCampaignSizePresets(builder);
  campaignEditorPreviewTargets.forEach((previewNode)=>{
   if(!(previewNode instanceof HTMLElement))return;
   const previewSurface=previewNode.classList.contains('campaign-preview-canvas-editor')?'editor':'launchpad';
   previewNode.innerHTML=DOMPurify.sanitize(renderCustomAdPreviewCard({platform:builder.platform,placement:builder.selectionToken,display_preferences:builder.creativePayload,targetUrl:builder.targetUrl,headline:builder.headline,secondaryTitle:builder.secondaryTitle,description:builder.description,ctaLabel:builder.ctaLabel,brandName:builder.brandName,sponsorLabel:builder.sponsorLabel,theme:builder.theme,imageUrl:builder.previewImageUrl,assetKind:builder.assetKind,assetMode:builder.assetMode,editable:false,previewSurface}));
  });
  if(campaignSelectedPreviewActions instanceof HTMLElement){
   const canPreviewVideo=builder.assetMode!=='TEXT_ONLY'&&builder.assetKind==='VIDEO'&&Boolean(builder.previewImageUrl);
   campaignSelectedPreviewActions.hidden=!canPreviewVideo;
   campaignSelectedPreviewActions.innerHTML=canPreviewVideo
    ?`<button type="button" class="btn btn-light" data-action="open-campaign-video-preview" data-preview-media-url="${esc(builder.previewImageUrl)}" data-preview-media-title="${esc(builder.headline||builder.titleFallback||'Selected video ad')}">Preview Video Ad</button><p class="subtle">Open the full template preview to inspect the live motion version of this ad.</p>`
    :'';
  }
  syncCampaignAssetUploadButton();
  bindCampaignEditorPreview();
  };
const resetCampaignCustomBuilder=()=>{
  campaignPrimaryFormatKey='DISPLAY';
  if(campaignBuilderWidth instanceof HTMLInputElement)campaignBuilderWidth.value='';
   if(campaignBuilderHeight instanceof HTMLInputElement)campaignBuilderHeight.value='';
   if(campaignBuilderTextPosition instanceof HTMLSelectElement)campaignBuilderTextPosition.value='AUTO';
   if(campaignBuilderMediaFit instanceof HTMLSelectElement)campaignBuilderMediaFit.value='AUTO';
  if(campaignBuilderContentBalance instanceof HTMLSelectElement)campaignBuilderContentBalance.value='AUTO';
  if(campaignBuilderHeadline instanceof HTMLInputElement)campaignBuilderHeadline.value='';
  if(campaignBuilderSecondaryTitle instanceof HTMLInputElement)campaignBuilderSecondaryTitle.value='';
  if(campaignBuilderDescription instanceof HTMLTextAreaElement)campaignBuilderDescription.value='';
  if(campaignBuilderCta instanceof HTMLInputElement)campaignBuilderCta.value='';
  if(campaignBuilderTheme instanceof HTMLSelectElement)campaignBuilderTheme.value='sunrise';
  if(campaignCreativeMode instanceof HTMLSelectElement)campaignCreativeMode.value='IMAGE_ONLY';
  const mediaAssetModeInput=document.getElementById('campaignAssetModeMedia');
  if(mediaAssetModeInput instanceof HTMLInputElement)mediaAssetModeInput.checked=true;
  if(campaignImageInput instanceof HTMLInputElement)campaignImageInput.value='';
  if(campaignTargetInput instanceof HTMLInputElement){
   campaignTargetInput.value='';
   delete campaignTargetInput.dataset.lastLinkTarget;
  }
  if(campaignImageFileInput instanceof HTMLInputElement)campaignImageFileInput.value='';
  resetCampaignLocalPreview();
  resetCampaignAssetUploadState();
  syncCampaignAccessInputs({forcePrimaryOnly:true});
  syncCampaignAssetMode();
  syncCampaignTarget();
  renderCampaignBuilder();
 };
 const campaignReadinessSnapshot=()=>{
  if(!(campaignForm instanceof HTMLFormElement))return {checks:[],completed:0,total:0,next:'Campaign form not available.',ready:false,geoSummary:'-',creativeModeLabel:'-',scheduleModeLabel:'-'};
  const values=formToObject(campaignForm);
  const builder=campaignBuilderState();
  const creativeMode=builder.creativeMode;
  const scheduleMode=String(values.schedule_mode||'ONE_TIME').toUpperCase();
  const imageUrl=builder.imageUrl;
  const targetUrl=builder.targetUrl;
  const title=String(values.title||'').trim();
  const platform=String(values.platform||'').trim();
  const category=String(values.category||'').trim();
  const budget=asFiniteNumber(values.budget);
  const bid=asFiniteNumber(values.bid_amount);
  const billingModel=String(values.billing_model||'CPM').toUpperCase();
  const startRaw=String(values.start_date||'').trim();
  const endRaw=String(values.end_date||'').trim();
  const hasFile=builder.hasLocalImageFile;
  const hasGeoSelection=Boolean(campaignGeoTargets instanceof HTMLSelectElement&&campaignGeoTargets.selectedOptions.length>0);
  const selectedGeoCount=campaignGeoTargets instanceof HTMLSelectElement?campaignGeoTargets.selectedOptions.length:0;
  const startOk=isValidDateValue(startRaw);
  const endOk=scheduleMode==='LONG_RUNNING'||isValidDateValue(endRaw);
  const dateOrderOk=(()=>{if(!startOk||!endOk||scheduleMode==='LONG_RUNNING')return true;const startDate=new Date(startRaw);const endDate=new Date(endRaw);return endDate.getTime()>=startDate.getTime();})();
  const checks=[
   {label:'Campaign title',ok:title.length>=2,next:'Add a campaign title (minimum 2 characters).'},
   {label:campaignSurfaceRequirementLabel(builder),ok:builder.assetMode==='TEXT_ONLY'?builder.hasTextContent:Boolean(imageUrl||hasFile),next:builder.assetMode==='TEXT_ONLY'?'Add headline, description, or CTA in the text-only layout.':'Provide an image, GIF, or video URL, or upload a file.'},
   {label:'Target URL for link-enabled creative',ok:creativeMode==='IMAGE_ONLY'||Boolean(targetUrl),next:'Add target URL or switch to no-link mode.'},
   {label:'Platform and category selected',ok:Boolean(platform&&category),next:'Select platform and category.'},
   {label:'Pricing model selected',ok:creativeMode==='IMAGE_ONLY'?billingModel==='CPM':['CPM','CPC'].includes(billingModel),next:creativeMode==='IMAGE_ONLY'?'Image-only campaigns support CPM only.':'Select CPM or CPC pricing model.'},
   {label:'Budget and bid',ok:Number.isFinite(budget)&&budget>0&&Number.isFinite(bid)&&bid>0,next:'Fill budget and bid with valid positive values.'},
   {label:'Start/end schedule window',ok:startOk&&endOk&&dateOrderOk,next:'Set valid start/end time. End must be after start for one-time schedule.'},
   {label:'Campaign policy accepted',ok:String(values.accept_campaign_policy||'')==='ACCEPTED',next:'Accept the campaign launch agreement.'},
  ];
  const completed=checks.filter((item)=>item.ok).length;
  const next=checks.find((item)=>!item.ok)?.next||'Ready to list campaign.';
  return {
   checks,
   completed,
   total:checks.length,
   next,
   ready:completed===checks.length,
   geoSummary:hasGeoSelection?`${selectedGeoCount} selected countries`:'All countries (default)',
   creativeModeLabel:builder.creativeModeLabel,
   scheduleModeLabel:scheduleMode==='LONG_RUNNING'?'Long Running':'One Time',
    customFormatLabel:`${builder.meta.formatLabel} / Access: ${builder.accessSummary}`,
    adSizeLabel:builder.size,
   };
  };
 const renderCampaignProgress=()=>{
  if(!(campaignProgressBox instanceof HTMLElement))return;
  const snapshot=campaignReadinessSnapshot();
  if(!snapshot.total){
   campaignProgressBox.innerHTML=DOMPurify.sanitize('<p>Campaign setup readiness will appear here.</p>');
   return;
  }
  campaignProgressBox.innerHTML=[
   `<p><strong>Campaign Readiness: ${snapshot.completed}/${snapshot.total}</strong> | ${esc(snapshot.next)}</p>`,
   `<p class="muted">Creative mode: ${esc(snapshot.creativeModeLabel)} | Custom format: ${esc(snapshot.customFormatLabel)} | Ad size: ${esc(snapshot.adSizeLabel)} | Schedule: ${esc(snapshot.scheduleModeLabel)} | Geo: ${esc(snapshot.geoSummary)}</p>`,
   `<div class="check-grid">${snapshot.checks.map((item,idx)=>checkBadge(`${idx+1}. ${item.label}`,item.ok)).join('')}</div>`,
  ].join('');
 };
 const syncCampaignBillingModel=()=>{
  if(!(campaignBillingModelSelect instanceof HTMLSelectElement))return;
  const mode=String(campaignCreativeMode?.value||'IMAGE_ONLY').toUpperCase();
  const cpcOption=campaignBillingModelSelect.querySelector('option[value="CPC"]');
  const current=String(campaignBillingModelSelect.value||'CPM').toUpperCase();
  if(mode==='IMAGE_ONLY'){
   if(['CPM','CPC'].includes(current))campaignBillingModelSelect.dataset.lastLinkBilling=current;
   if(cpcOption instanceof HTMLOptionElement){
    cpcOption.disabled=true;
    cpcOption.hidden=true;
   }
   campaignBillingModelSelect.value='CPM';
   return;
  }
  if(cpcOption instanceof HTMLOptionElement){
   cpcOption.disabled=false;
   cpcOption.hidden=false;
  }
  const preferred=String(campaignBillingModelSelect.dataset.lastLinkBilling||'').toUpperCase();
  if(preferred==='CPC'){
   campaignBillingModelSelect.value='CPC';
  }else if(!['CPM','CPC'].includes(current)){
   campaignBillingModelSelect.value='CPM';
  }
 };
 const syncCampaignTarget=()=>{
  const mode=String(campaignCreativeMode?.value||'IMAGE_ONLY');
  if(campaignTargetInput instanceof HTMLInputElement){
   const targetField=campaignTargetInput.closest('label');
   if(mode==='IMAGE_ONLY'){
    const currentValue=String(campaignTargetInput.value||'').trim();
   if(currentValue)campaignTargetInput.dataset.lastLinkTarget=currentValue;
    campaignTargetInput.required=false;
    campaignTargetInput.disabled=true;
    campaignTargetInput.value='';
    campaignTargetInput.placeholder='Disabled for no-link creative';
    if(targetField instanceof HTMLElement)targetField.style.display='none';
   }else{
    campaignTargetInput.required=true;
    campaignTargetInput.disabled=false;
    if(!String(campaignTargetInput.value||'').trim()&&String(campaignTargetInput.dataset.lastLinkTarget||'').trim())campaignTargetInput.value=String(campaignTargetInput.dataset.lastLinkTarget||'').trim();
    campaignTargetInput.placeholder='https://yourdomain.com/landing-page';
    if(targetField instanceof HTMLElement)targetField.style.display='';
   }
  }
  syncCampaignBillingModel();
 };
  const syncCampaignSchedule=()=>{if(!(campaignEndInput instanceof HTMLInputElement))return;const mode=String(campaignScheduleMode?.value||'ONE_TIME');if(mode==='LONG_RUNNING'){campaignEndInput.required=false;campaignEndInput.placeholder='Optional for long-running';}else{campaignEndInput.required=true;campaignEndInput.placeholder='Required for one-time campaign';}};
  const isGeoFormTarget=(target)=>Boolean(
   target===campaignGeoSearch||
   target===campaignGeoTargets||
   (target instanceof HTMLElement&&campaignGeoTargets instanceof HTMLSelectElement&&campaignGeoTargets.contains(target))
  );
  const countries=geoCountryOptions();
  let lastGeoAnchorIndex=-1;
  const captureGeoScrollState=()=>{
   const trackedNodes=[];
   let current=campaignGeoTargets instanceof HTMLElement?campaignGeoTargets.parentElement:null;
   while(current){
    const style=window.getComputedStyle(current);
    const overflowValue=`${style.overflow} ${style.overflowY} ${style.overflowX}`;
    const canScroll=/auto|scroll|overlay/i.test(overflowValue)&&(current.scrollHeight>current.clientHeight+1||current.scrollWidth>current.clientWidth+1);
    if(canScroll)trackedNodes.push({node:current,top:current.scrollTop,left:current.scrollLeft});
    current=current.parentElement;
   }
   return {
    selectTop:campaignGeoTargets instanceof HTMLSelectElement?campaignGeoTargets.scrollTop:0,
    selectLeft:campaignGeoTargets instanceof HTMLSelectElement?campaignGeoTargets.scrollLeft:0,
    pageTop:window.scrollY||window.pageYOffset||0,
    pageLeft:window.scrollX||window.pageXOffset||0,
    nodes:trackedNodes,
   };
  };
  const restoreGeoScrollState=(state)=>{
   if(!(campaignGeoTargets instanceof HTMLSelectElement)||!state)return;
   campaignGeoTargets.scrollTop=Number(state.selectTop||0);
   campaignGeoTargets.scrollLeft=Number(state.selectLeft||0);
   state.nodes.forEach((entry)=>{
    if(!(entry?.node instanceof HTMLElement))return;
    entry.node.scrollTop=Number(entry.top||0);
    entry.node.scrollLeft=Number(entry.left||0);
   });
   window.scrollTo({top:Number(state.pageTop||0),left:Number(state.pageLeft||0),behavior:'auto'});
   try{
    campaignGeoTargets.focus({preventScroll:true});
   }catch{
    campaignGeoTargets.focus();
   }
  };
  const preserveGeoScrollState=(work)=>{
   if(!(campaignGeoTargets instanceof HTMLSelectElement)){
    if(typeof work==='function')work();
    return;
   }
   const state=captureGeoScrollState();
   if(typeof work==='function')work();
   const restore=()=>restoreGeoScrollState(state);
   restore();
   window.requestAnimationFrame(restore);
   window.setTimeout(restore,0);
  };
  const refreshGeoHint=()=>{if(!(campaignGeoTargets instanceof HTMLSelectElement)||!(campaignGeoHint instanceof HTMLElement))return;const options=Array.from(campaignGeoTargets.options);const total=options.length;const visible=options.filter((option)=>!option.hidden).length;const selected=Array.from(campaignGeoTargets.selectedOptions).length;campaignGeoHint.textContent=`Countries loaded: ${total}. Visible: ${visible}. Selected: ${selected}. Click to toggle countries (Ctrl not required). Leave selection empty for all countries.`;};
  const renderGeoOptions=()=>{if(!(campaignGeoTargets instanceof HTMLSelectElement))return;const selected=new Set(Array.from(campaignGeoTargets.selectedOptions).map((x)=>x.value));campaignGeoTargets.innerHTML=DOMPurify.sanitize(countries.map((item)=>`<option value="${esc(item.code)}"${selected.has(item.code)?' selected':''}>${esc(item.name)} (${esc(item.code)})</option>`).join(''));refreshGeoHint();};
  const applyGeoFilter=()=>{if(!(campaignGeoTargets instanceof HTMLSelectElement))return;const q=String(campaignGeoSearch instanceof HTMLInputElement?campaignGeoSearch.value:'').trim().toLowerCase();Array.from(campaignGeoTargets.options).forEach((option)=>{const text=String(option.textContent||'').toLowerCase();option.hidden=Boolean(q)&&!text.includes(q);});refreshGeoHint();};
  const syncCampaignCategories=()=>{if(!(campaignCategorySelect instanceof HTMLSelectElement))return;populateCategorySelect(campaignCategorySelect,campaignPlatformSelect instanceof HTMLSelectElement?campaignPlatformSelect.value:'WEB',false);};
  setCampaignEditorOpen(false);
  syncCampaignEditorStep();
  syncCampaignAccessInputs({forcePrimaryOnly:true});
  syncCampaignTarget();
  syncCampaignSchedule();
  syncCampaignCategories();
  loadCampaignFundingStatus();
  renderGeoOptions();
  const restoredCampaignDraft=restoreCampaignDraft();
  renderCampaignBuilder();
  renderCampaignProgress();
  applyGeoFilter();
  renderCampaignLaunchGuardrail();
  if(restoredCampaignDraft)toast('Recovered your saved campaign draft.');
  openCampaignEditorBtn?.addEventListener('click',()=>{markCampaignSetupDirty();renderCampaignBuilder();setCampaignEditorOpen(true,1);});
  resetCampaignBuilderBtn?.addEventListener('click',()=>{markCampaignSetupDirty();resetCampaignCustomBuilder();renderCampaignProgress();});
  campaignQuickSizePresets?.addEventListener('click',(event)=>{
   const target=event.target;
   if(!(target instanceof Element))return;
   const button=target.closest('[data-size-preset]');
   if(!(button instanceof HTMLButtonElement))return;
   const preset=String(button.dataset.sizePreset||'').trim().toUpperCase();
   if(preset==='AUTO'){
    applyCampaignResponsiveTemplate(null);
   }else{
    const [width,height]=preset.split('X').map((value)=>Number(value));
    if(Number.isFinite(width)&&Number.isFinite(height))applyCampaignResponsiveTemplate({width,height});
   }
   renderCampaignBuilder();
   renderCampaignProgress();
  });
  campaignBuilderEditorDoneBtn?.addEventListener('click',()=>{markCampaignSetupDirty();renderCampaignBuilder();renderCampaignProgress();setCampaignEditorOpen(false);});
  campaignEditorBackBtn?.addEventListener('click',()=>{markCampaignSetupDirty();setCampaignEditorStep(currentCampaignEditorStep-1);renderCampaignBuilder();renderCampaignProgress();});
  campaignEditorNextBtn?.addEventListener('click',()=>{
   if(!validateCampaignEditorStep(currentCampaignEditorStep))return;
   markCampaignSetupDirty();
   setCampaignEditorStep(currentCampaignEditorStep+1);
   renderCampaignBuilder();
   renderCampaignProgress();
  });
  campaignBuilderEditor?.addEventListener('click',(event)=>{
   const target=event.target;
   if(!(target instanceof HTMLElement))return;
   if(target.dataset.action==='close-campaign-editor'){
    renderCampaignBuilder();
    renderCampaignProgress();
    setCampaignEditorOpen(false);
   }
  });
  campaignBuilderEditor?.addEventListener('input',(event)=>{
   const target=event.target;
   if(!(target instanceof HTMLElement))return;
   if(target.dataset.previewEdit||target.closest('[data-preview-edit]'))return;
   if(!target.closest('#campaignBuilderEditor'))return;
   markCampaignSetupDirty();
   renderCampaignBuilder();
   renderCampaignProgress();
  });
  campaignBuilderEditor?.addEventListener('change',(event)=>{
   const target=event.target;
   if(!(target instanceof HTMLElement))return;
   if(target.dataset.previewEdit||target.closest('[data-preview-edit]'))return;
   if(!target.closest('#campaignBuilderEditor'))return;
   markCampaignSetupDirty();
   renderCampaignBuilder();
   renderCampaignProgress();
  });
  autoNormalizeUrlField(campaignImageInput,normalizeCampaignImageUrlInput);
  autoNormalizeUrlField(campaignTargetInput,(value)=>normalizePublicHttpsUrlInput(value,'Campaign target URL'));
  campaignImageInput?.addEventListener('input',()=>{const value=String(campaignImageInput.value||'').trim();if(value){campaignBrokenImageUrls.delete(value);lastCampaignImageErrorUrl='';}if(!campaignImageUrlProgrammaticUpdate&&value!==String(campaignAssetUploadedUrl||'').trim()){campaignAssetUploadToken+=1;campaignAssetManualUrlOverride=Boolean(value);campaignAssetUploadStatus='IDLE';campaignAssetUploadError='';campaignAssetUploadPromise=null;syncCampaignAssetUploadButton();}});
  campaignImageInput?.addEventListener('change',()=>{const value=String(campaignImageInput.value||'').trim();if(value){campaignBrokenImageUrls.delete(value);lastCampaignImageErrorUrl='';}if(!campaignImageUrlProgrammaticUpdate&&value!==String(campaignAssetUploadedUrl||'').trim()){campaignAssetUploadToken+=1;campaignAssetManualUrlOverride=Boolean(value);campaignAssetUploadStatus='IDLE';campaignAssetUploadError='';campaignAssetUploadPromise=null;syncCampaignAssetUploadButton();renderCampaignBuilder();renderCampaignProgress();}});
  campaignAssetModeInputs.forEach((input)=>input.addEventListener('change',()=>{markCampaignSetupDirty();syncCampaignAssetMode();renderCampaignBuilder();renderCampaignProgress();renderCampaignLaunchGuardrail();}));
  campaignCreativeMode?.addEventListener('change',()=>{markCampaignSetupDirty();syncCampaignTarget();renderCampaignBuilder();});
  campaignScheduleMode?.addEventListener('change',()=>{markCampaignSetupDirty();syncCampaignSchedule();renderCampaignProgress();renderCampaignLaunchGuardrail();});
  campaignPlatformSelect?.addEventListener('change',()=>{markCampaignSetupDirty();syncCampaignCategories();renderCampaignBuilder();renderCampaignProgress();renderCampaignLaunchGuardrail();});
  campaignGeoSearch?.addEventListener('input',applyGeoFilter);
campaignFormatAccessInputs.forEach((input)=>input.addEventListener('change',()=>{
 markCampaignSetupDirty();
 if(input instanceof HTMLInputElement&&input.checked)campaignPrimaryFormatKey=normalizeCustomAdFormat(input.value);
 syncCampaignAccessInputs();
 renderCampaignBuilder();
 renderCampaignProgress();
}));
  [campaignBuilderWidth,campaignBuilderHeight,campaignBuilderHeadline,campaignBuilderSecondaryTitle,campaignBuilderDescription,campaignBuilderCta].forEach((node)=>node?.addEventListener('input',()=>{markCampaignSetupDirty();renderCampaignBuilder();renderCampaignProgress();renderCampaignLaunchGuardrail();}));
  [campaignBuilderTheme,campaignBuilderTextPosition,campaignBuilderMediaFit,campaignBuilderContentBalance].forEach((node)=>node?.addEventListener('change',()=>{markCampaignSetupDirty();renderCampaignBuilder();renderCampaignProgress();renderCampaignLaunchGuardrail();}));
 campaignGeoSelectAllBtn?.addEventListener('click',()=>{if(!(campaignGeoTargets instanceof HTMLSelectElement))return;preserveGeoScrollState(()=>{markCampaignSetupDirty();Array.from(campaignGeoTargets.options).forEach((option)=>{if(!option.hidden)option.selected=true;});refreshGeoHint();});});
 campaignGeoClearBtn?.addEventListener('click',()=>{if(!(campaignGeoTargets instanceof HTMLSelectElement))return;preserveGeoScrollState(()=>{markCampaignSetupDirty();Array.from(campaignGeoTargets.options).forEach((option)=>{option.selected=false;});refreshGeoHint();});});
 campaignGeoTargets?.addEventListener('mousedown',(event)=>{
  if(!(campaignGeoTargets instanceof HTMLSelectElement))return;
  const target=event.target;
  if(!(target instanceof HTMLOptionElement))return;
  event.preventDefault();
  preserveGeoScrollState(()=>{
   markCampaignSetupDirty();
   const options=Array.from(campaignGeoTargets.options);
   const targetIndex=options.indexOf(target);
   if(event.shiftKey&&lastGeoAnchorIndex>=0&&targetIndex>=0){
    const start=Math.min(lastGeoAnchorIndex,targetIndex);
    const end=Math.max(lastGeoAnchorIndex,targetIndex);
    for(let idx=start;idx<=end;idx+=1){
     const option=options[idx];
     if(option&&!option.hidden)option.selected=true;
    }
   }else{
    target.selected=!target.selected;
    lastGeoAnchorIndex=targetIndex;
   }
   refreshGeoHint();
  });
 });
 campaignGeoTargets?.addEventListener('change',()=>{if(!(campaignGeoTargets instanceof HTMLSelectElement))return;preserveGeoScrollState(()=>{markCampaignSetupDirty();refreshGeoHint();});});
campaignImageFileInput?.addEventListener('change',async()=>{
 markCampaignSetupDirty();
 const file=campaignSelectedFile();
 campaignAssetManualUrlOverride=false;
 resetCampaignAssetUploadState({preserveUploadedUrl:true});
 await setCampaignLocalPreviewFile(file);
 renderCampaignBuilder();
 renderCampaignProgress();
 if(file instanceof File&&selectedCampaignAssetMode()!=='TEXT_ONLY'){
  ensureCampaignAssetUploaded({manual:false,silent:true}).catch(()=>{});
 }
});
uploadCampaignImageBtn?.addEventListener('click',async()=>{
 try{
  const builder=campaignBuilderState();
  if(builder.assetMode==='TEXT_ONLY'){
   toast('Text-only mode does not require media upload.');
   return;
  }
  if(!(campaignSelectedFile() instanceof File)){
   toast('Please choose an image, GIF, or video file first.');
   return;
  }
  markCampaignSetupDirty();
  await ensureCampaignAssetUploaded({manual:true,silent:false});
 }catch{}
});
  campaignForm?.addEventListener('input',(event)=>{
   const target=event.target;
   if(target instanceof HTMLElement&&(target.dataset.previewEdit||target.closest('[data-preview-edit]')))return;
   markCampaignSetupDirty();
    if(isGeoFormTarget(target)){
     refreshGeoHint();
     return;
    }
    renderCampaignBuilder();
    renderCampaignProgress();
    renderCampaignLaunchGuardrail();
   });
 campaignForm?.addEventListener('change',(event)=>{markCampaignSetupDirty();const target=event?.target;if(isGeoFormTarget(target)){refreshGeoHint();return;}renderCampaignBuilder();renderCampaignProgress();renderCampaignLaunchGuardrail();});

 campaignForm?.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);
  if(!formEl)return;
  const v=formToObject(formEl);
  if(String(v.accept_campaign_policy||'')!=='ACCEPTED')return toast('Campaign launch agreement required.');
  try{
   const builder=campaignBuilderState();
   const creativeMode=builder.creativeMode;
   const requiresMediaAsset=builder.assetMode!=='TEXT_ONLY';
   const scheduleMode=String(v.schedule_mode||'ONE_TIME').toUpperCase();
   const billingModel=String(v.billing_model||'CPM').toUpperCase();
   if(creativeMode==='IMAGE_ONLY'&&billingModel==='CPC')throw new Error('Image-only campaigns support CPM only.');
   const normalizedBillingModel=creativeMode==='IMAGE_ONLY'?'CPM':(['CPM','CPC'].includes(billingModel)?billingModel:'CPM');
   const selectedPlatforms=selectedCampaignPlatforms();
   const totalBudget=Number(v.budget||0);
   const spendableBalance=Math.max(0,Number(state.payments?.spendable_balance??0));
   const startDate=new Date(String(v.start_date||''));
   const endRaw=String(v.end_date||'').trim();
   const endDate=endRaw?new Date(endRaw):null;
   const selectedGeo=campaignGeoTargets instanceof HTMLSelectElement?Array.from(campaignGeoTargets.selectedOptions).map((option)=>String(option.value||'').trim().toUpperCase()).filter((code)=>/^[A-Z]{2}$/.test(code)):[];
   let imageUrlRaw=builder.imageUrl;
    if(requiresMediaAsset&&campaignSelectedFile() instanceof File&&!campaignAssetManualUrlOverride){
     try{
      const uploadedUrl=await ensureCampaignAssetUploaded({manual:false,silent:true});
      if(uploadedUrl)imageUrlRaw=uploadedUrl;
     }catch(uploadError){
      if(!imageUrlRaw){
       throw uploadError;
      }
      toast(`Auto-upload failed, using pasted URL. ${errMsg(uploadError)}`);
     }
    }
   if(!requiresMediaAsset&&!builder.hasTextContent)throw new Error('Text-only post requires headline, description, or CTA before launch.');
   if(requiresMediaAsset&&!imageUrlRaw)throw new Error('Campaign creative asset URL or upload is required.');
   if(requiresMediaAsset&&campaignBrokenImageUrls.has(String(imageUrlRaw||'').trim()))throw new Error('Campaign creative asset URL is not reachable. Upload again or use a valid URL.');
   const imageUrl=requiresMediaAsset?normalizeCampaignImageUrlInput(imageUrlRaw):undefined;
   const targetUrl=String(builder.targetUrl||'').trim()?normalizePublicHttpsUrlInput(builder.targetUrl,'Campaign target URL'):'';
   if(Number.isNaN(startDate.getTime()))throw new Error('Valid start date required.');
   if(scheduleMode==='ONE_TIME'&&(!endDate||Number.isNaN(endDate.getTime())))throw new Error('End date required for one-time campaign.');
   if(creativeMode==='IMAGE_WITH_LINK'&&!targetUrl)throw new Error('Target URL required for Image + Link campaign.');
   if(!Number.isFinite(totalBudget)||totalBudget<=0)throw new Error('Total budget must be a positive number.');
   const baseTitle=String(v.title||'').trim();
   if(spendableBalance<totalBudget)throw new Error(`Insufficient campaign balance. Required ${inr(totalBudget)}, available ${inr(spendableBalance)}. Add funds from Payments first.`);
   const dailyCapRaw=String(v.daily_impression_cap||'').trim()?Number(v.daily_impression_cap):undefined;
   const splitBudgets=splitMoneyAcrossTargets(totalBudget,selectedPlatforms.length);
   const splitDailyCaps=typeof dailyCapRaw==='number'&&Number.isFinite(dailyCapRaw)?splitIntegerAcrossTargets(dailyCapRaw,selectedPlatforms.length):[];
   const bidAmount=Number(v.bid_amount||0);
   if(!baseTitle||baseTitle.length<2)throw new Error('Campaign title must be at least 2 characters.');
   if(!Number.isFinite(bidAmount)||bidAmount<=0)throw new Error('Base bid price must be greater than zero.');
   if(splitBudgets.some((amount)=>amount<=0))throw new Error('Increase total budget before launch.');
   if(splitBudgets.some((amount)=>amount<bidAmount))throw new Error(`Campaign budget must stay above the base bid. Increase total budget or reduce bid from ${inr(bidAmount)}.`);
   if(splitDailyCaps.length&&splitDailyCaps.some((cap)=>cap<100))throw new Error('Increase daily impression cap to at least 100 before launch.');
   const basePayload={
    description:String(v.description||'').trim()||undefined,
    image_url:imageUrl,
    creative_mode:creativeMode,
    target_url:creativeMode==='IMAGE_WITH_LINK'?targetUrl:undefined,
    geo_target:selectedGeo,
    category:String(v.category||'GENERAL'),
    device_target:String(v.device_target||'ALL').toUpperCase(),
    bid_amount:bidAmount,
    billing_model:normalizedBillingModel,
    expected_ctr:String(v.expected_ctr||'').trim()?Number(v.expected_ctr):undefined,
    schedule_mode:scheduleMode,
    start_date:startDate.toISOString(),
    end_date:endDate?endDate.toISOString():undefined,
    accept_ad_policy:true,
   };
   const requests=selectedPlatforms.map((platform,index)=>{
    const variantLabel=platform==='APP'?'App':'Web';
    const variantBudget=splitBudgets[index];
    const variantDailyCap=splitDailyCaps[index];
    const variantSize=selectedPlatforms.length>1?inferCampaignAdSize(platform,creativeMode,selectedCampaignFormat(),selectedCampaignLayout()):builder.size;
     const payload={
      ...basePayload,
      title:selectedPlatforms.length>1?`${baseTitle} (${variantLabel})`:baseTitle,
      creative_payload:sanitizeCampaignCreativePayloadForSubmit(builder.creativePayload),
      platform,
      budget:variantBudget,
     total_amount:variantBudget,
     daily_impression_cap:typeof variantDailyCap==='number'&&variantDailyCap>0?variantDailyCap:undefined,
     ad_size:variantSize,
    };
    return request('/api/campaigns',{method:'POST',body:payload})
     .then((response)=>extractData(response))
     .then((campaign)=>({ok:true,campaign,platform}))
     .catch((error)=>({ok:false,error,platform}));
   });
   const results=await Promise.all(requests);
   const successfulResults=results.filter((item)=>item.ok);
   const failedResults=results.filter((item)=>!item.ok);
  if(!successfulResults.length){
   throw failedResults[0]?.error||new Error('Campaign launch failed.');
  }
  safeFormReset(formEl);
  clearCampaignDraft();
  resetCampaignCustomBuilder();
  syncCampaignTarget();
  syncCampaignSchedule();
   renderGeoOptions();
   applyGeoFilter();
   renderCampaignBuilder();
   renderCampaignProgress();
   renderCampaignLaunchGuardrail();
   resetCampaignSetupDirty();
   await loadCampaignFundingStatus();
   await loadCampaigns();
   renderCampaigns();
   if(failedResults.length){
    const firstFailed=failedResults[0];
    toast(`${successfulResults.length} campaign variant listed. ${failedResults.length} failed: ${errMsg(firstFailed.error)}`);
    setCampaignSubmissionStatus('Partial launch result',`${successfulResults.length} variant listed successfully and ${failedResults.length} variant failed. Review campaign list and retry only the failed scope if needed.`);
    return;
   }
   const createdCampaign=successfulResults[0]?.campaign;
   if(selectedPlatforms.length>1){
    toast('Campaign listed as separate Web and App variants.');
    setCampaignSubmissionStatus('Launch complete','Web and App campaign variants were listed successfully with split budget.');
    return;
   }
   const status=String(createdCampaign&&createdCampaign.status||'').toUpperCase();
   const reason=campaignPolicyReason(createdCampaign);
   if(status==='PENDING')toast(reason||'Campaign submitted for admin review.');
   else if(status==='REJECTED')toast(reason||'Campaign rejected by policy checks.');
   else if(status==='ACTIVE')toast('Campaign listed successfully.');
   else toast('Campaign created.');
   setCampaignSubmissionStatus('Launch complete',status==='PENDING'?'Campaign submitted for admin review.':'Campaign listed successfully.');
  }catch(err){
   const message=errMsg(err);
   setCampaignSubmissionStatus('Launch blocked',message);
   toast(message);
  }
 });

ensureCampaignVariantLabModal();
ensureCampaignVideoPreviewModal();
campaignSelectedPreviewActions?.addEventListener('click',(event)=>{
 const target=event.target;
 if(!(target instanceof HTMLElement))return;
 const button=target.closest('button[data-action="open-campaign-video-preview"]');
 if(!(button instanceof HTMLButtonElement))return;
 openCampaignVideoPreview({
  url:String(button.dataset.previewMediaUrl||'').trim(),
  title:String(button.dataset.previewMediaTitle||'').trim()||'Selected video ad',
  builder:campaignBuilderState(),
 });
});
document.getElementById('loadCampaignsBtn')?.addEventListener('click',async()=>{try{resetCampaignSetupDirty();await refreshCampaignList(false,{force:true});}catch(err){toast(errMsg(err));}});
 document.getElementById('campaignStatusFilter')?.addEventListener('change',renderCampaigns);
 document.getElementById('campaignSearchInput')?.addEventListener('input',renderCampaigns);
 document.getElementById('campaignVariantLabLaunchBtn')?.addEventListener('click',async(event)=>{
  const button=event.currentTarget;
  if(!(button instanceof HTMLButtonElement))return;
  const campaignId=String(button.dataset.campaignId||'').trim();
  const count=Math.max(1,Number.parseInt(String(button.dataset.variantCount||'3'),10)||3);
  if(!campaignId)return;
  if(!confirm(`Launch ${count} AI-generated campaign variants for this source campaign?`))return;
  try{
   button.disabled=true;
   await launchCampaignVariantPack(campaignId,count);
  }catch(err){
   toast(errMsg(err));
  }finally{
   button.disabled=false;
  }
 });
 document.getElementById('campaignsTableBody')?.addEventListener('click',async(e)=>{
  const target=e.target;
  if(!(target instanceof HTMLElement))return;
  const button=target.closest('button[data-action][data-id]');
  if(!(button instanceof HTMLButtonElement))return;
  const id=String(button.dataset.id||'').trim();
  const action=String(button.dataset.action||'').trim();
  if(!id||!action)return;
  try{
   if(action==='campaign-pacing'){
    button.disabled=true;
    try{
     const snapshot=extractData(await request(`/api/campaigns/${encodeURIComponent(id)}/pacing`));
     showCampaignPacing(snapshot);
    }finally{button.disabled=false;}
    return;
   }
   if(action==='pause-campaign'){
    await request(`/api/campaigns/${encodeURIComponent(id)}`,{method:'PATCH',body:{status:'PAUSED'}});
    await loadCampaigns();
    renderCampaigns();
    toast('Campaign paused.');
    return;
   }
   if(action==='resume-campaign'){
    await request(`/api/campaigns/${encodeURIComponent(id)}`,{method:'PATCH',body:{status:'ACTIVE'}});
   await loadCampaigns();
   renderCampaigns();
   toast('Campaign resumed.');
   return;
   }
   if(action==='campaign-insights'){
    await openCampaignInsights(id,button);
    return;
   }
   if(action==='creative-preflight'){
    await window.openCreativePreflight(id,button);
    return;
   }
   if(action==='variant-comparison'){
    await window.openCreativeVariantComparison(id,button);
    return;
   }
   if(action==='preview-campaign-variants'){
    await previewCampaignVariantPack(id);
    return;
   }
   if(action==='launch-campaign-variants'){
    if(!confirm('Launch a compact 3-variant AI A/B pack for this campaign?'))return;
    await launchCampaignVariantPack(id,3);
    return;
   }
   if(action==='stop-settle-campaign'){
    const current=state.campaigns.find((x)=>String(x.id)===String(id));
    if(!current){toast('Campaign not found. Refresh and retry.');return;}
    const budget=Math.max(0,Number(current.budget||0));
    const spent=Math.max(0,Number(current.spent||0));
    const refundable=Math.max(0,Number((budget-spent).toFixed(2)));
    if(refundable<=0){toast('No refundable balance left. Campaign can be paused only.');return;}
    if(!confirm(`Stop this campaign and settle billing? Refund: ${inr(refundable)}`))return;
    await request(`/api/campaigns/${encodeURIComponent(id)}/settle`,{method:'PATCH'});
    await loadCampaigns();
    renderCampaigns();
    toast('Campaign stopped, settled, and closed.');
    return;
   }
  }catch(err){
   toast(errMsg(err));
  }
 });

 renderCampaignProgress();
const canAutoRefreshCampaignList=()=>{
 const editorOpen=Boolean(campaignBuilderEditor instanceof HTMLElement&&!campaignBuilderEditor.hidden)||document.body.classList.contains('campaign-editor-open');
 if(editorOpen)return false;
 if(!campaignSetupDirty)return true;
 return Date.now()-campaignLastInteractionAt>180000;
};
const refreshCampaignList=async(silent=false,options={})=>{
 const force=Boolean(options&&options.force);
 if(!force&&!canAutoRefreshCampaignList())return;
 try{
   await loadCampaigns();
   renderCampaigns();
  }catch(err){
   if(!silent)toast(errMsg(err));
  }
 };
refreshCampaignList(false).catch(()=>{});
startPageAutoRefresh(()=>refreshCampaignList(true));
}
function normalizePaymentNotes(notes){
 if(!notes)return null;
 if(typeof notes==='string')return parseJSON(notes,null);
 if(typeof notes==='object')return notes;
 return null;
}
function formatPaymentType(type){
 const raw=String(type||'PAYMENT').toUpperCase();
 if(raw==='DEPOSIT')return 'Deposit';
 if(raw==='WITHDRAWAL')return 'Withdrawal';
 return raw.charAt(0)+raw.slice(1).toLowerCase();
}
function paymentOrderExpiryWindowMinutes(){
 const minutes=Number(state.payments.pending_order_expiry_minutes||20);
 return Number.isFinite(minutes)&&minutes>0?minutes:20;
}
function paymentOrderExpiryValue(tx){
 const notes=normalizePaymentNotes(tx?.notes);
 const direct=tx?.expires_at||notes?.order_expires_at||null;
 if(direct){
  const parsed=new Date(direct);
  if(!Number.isNaN(parsed.getTime()))return parsed.toISOString();
 }
 const created=tx?.created_at?new Date(tx.created_at):null;
 if(created&&!Number.isNaN(created.getTime()))return new Date(created.getTime()+paymentOrderExpiryWindowMinutes()*60*1000).toISOString();
 return null;
}
function transactionDescription(tx){
 const type=String(tx?.type||'PAYMENT').toUpperCase();
 const status=String(tx?.status||'PENDING').toUpperCase();
 const provider=String(tx?.provider||'').toLowerCase();
 const notes=normalizePaymentNotes(tx?.notes);
 if(type==='WITHDRAWAL'){
  const requested=Number(notes?.requested_amount??tx?.amount??0);
  const fee=Number(notes?.maintenance_fee??0);
  const net=Number(notes?.net_payout??Math.max(0,requested-fee));
  const providerStatus=String(notes?.provider_status||tx?.status||'PENDING').toUpperCase();
  const providerCode=String(notes?.provider_status_code||'').trim();
  return `Withdrawal | Requested ${inr(requested)} | Fee ${inr(fee)} | Net ${inr(net)} | Provider ${providerStatus}${providerCode?` (${providerCode})`:''}`;
 }
 if(type==='DEPOSIT'){
  const expiresAt=paymentOrderExpiryValue(tx);
  const expiresLabel=expiresAt?formatDate(expiresAt):`${paymentOrderExpiryWindowMinutes()} minutes`;
  if(status==='EXPIRED')return `Deposit via Razorpay | Expired ${expiresAt?`at ${expiresLabel}`:`after ${paymentOrderExpiryWindowMinutes()} minutes`}`;
 if(status==='PENDING')return `Deposit via Razorpay | Complete before ${expiresLabel}`;
 if(Boolean(notes?.settled_after_expiry_window))return 'Deposit via Razorpay | Settled safely after delayed provider confirmation';
 if(provider==='razorpay')return 'Deposit via Razorpay';
 return 'Wallet Deposit';
}
if(type==='ADJUSTMENT'){
  if(provider==='signup_ad_credit_bonus')return 'Historical ad credit adjustment';
  if(provider==='qualified_deposit_bonus')return 'Historical deposit credit adjustment';
  if(provider==='campaign_funding_ad_credit')return 'Campaign budget reserved from ad credit';
  if(provider==='campaign_funding_wallet')return 'Campaign budget reserved from wallet';
  if(provider==='campaign_refund_ad_credit')return 'Campaign refund to ad credit';
  if(provider==='campaign_refund_wallet')return 'Campaign refund to wallet';
  if(provider==='campaign_settlement_refund_ad_credit')return 'Campaign settlement refund to ad credit';
  if(provider==='campaign_settlement_refund_wallet')return 'Campaign settlement refund to wallet';
  if(provider==='publisher_impression_revenue')return 'Publisher earnings credited from impressions';
  if(provider==='publisher_click_revenue')return 'Publisher earnings credited from clicks';
  if(provider==='withdrawal_reversal_wallet')return 'Withdrawal reversed back to wallet after provider failure';
  return 'Balance adjustment';
 }
 return formatPaymentType(type);
}
function formatLedgerIntegrity(integrity){
 if(!integrity||typeof integrity!=='object')return 'Ledger integrity checks are not available.';
 const wallet=integrity.wallet&&typeof integrity.wallet==='object'?integrity.wallet:{};
 const adCredit=integrity.ad_credit&&typeof integrity.ad_credit==='object'?integrity.ad_credit:{};
 const walletDelta=Number(wallet.delta||0);
 const adCreditDelta=Number(adCredit.delta||0);
 const pendingDeposits=Number(integrity.pending_deposits||0);
 const expiredDeposits=Number(integrity.expired_deposits||0);
 const pendingWithdrawals=Number(integrity.pending_withdrawals||0);
 const reviewRequired=Boolean(integrity.requires_manual_review);
 return [
  `Wallet ledger: ${wallet.matches?'MATCHED':'REVIEW'} | Actual ${inr(wallet.actual||0)} | Expected ${inr(wallet.expected||0)} | Delta ${inr(walletDelta)}`,
  `Ad credit ledger: ${adCredit.matches?'MATCHED':'REVIEW'} | Actual ${inr(adCredit.actual||0)} | Expected ${inr(adCredit.expected||0)} | Delta ${inr(adCreditDelta)}`,
  `Pending settlement locks: deposits ${pendingDeposits} | expired unpaid deposits ${expiredDeposits} | withdrawals ${pendingWithdrawals}`,
  `Ledger rows tracked: ${Number(integrity.ledger_entries||0)}`,
  reviewRequired?'Status: Manual review recommended because one or more balance deltas are non-zero.':'Status: No mismatch detected in current ledger snapshot.',
 ].join('\n');
}
function formatSettlementProtection(payments){
 const integrity=payments&&typeof payments==='object'?payments.integrity||{}:{};
 const defaultMethod=payments&&typeof payments==='object'?payments.default_method||null:null;
 const methodType=defaultMethod?String(defaultMethod.type||'').toUpperCase():'';
 const beneficiaryLinked=Boolean(defaultMethod&&defaultMethod.cashfree_beneficiary_id);
 const expiryMinutes=Number(payments&&payments.pending_order_expiry_minutes||20);
 return [
  'Funds stay recorded until provider settlement and retention windows are completed.',
  `Unpaid add-funds orders auto-expire after ${expiryMinutes} minutes instead of remaining pending indefinitely.`,
  `Default payout method: ${defaultMethod?`${methodType||'METHOD'} - ${defaultMethod.account_holder||'-'}`:'Not configured'}`,
  `Beneficiary link: ${defaultMethod?(beneficiaryLinked?'Linked to Cashfree':'Not linked to Cashfree yet'):'Add a default payout method first'}`,
  `Pending deposits: ${Number(integrity.pending_deposits||0)} | Expired unpaid deposits: ${Number(integrity.expired_deposits||0)} | Pending withdrawals: ${Number(integrity.pending_withdrawals||0)}`,
  'Campaigns that pass their scheduled end time are auto-settled so unused budget does not remain locked.',
 'Settlement history stays traceable through ledger references and provider reconciliation records.',
 ].join('\n');
}
function formatPaymentProviderDiagnostics(details){
 const diagnostics=details&&typeof details==='object'?details:{};
 const razorpay=diagnostics.razorpay&&typeof diagnostics.razorpay==='object'?diagnostics.razorpay:{};
 const cashfree=diagnostics.cashfree&&typeof diagnostics.cashfree==='object'?diagnostics.cashfree:{};
 return [
  `Razorpay: ${razorpay.ready?'READY':'NOT READY'} | Mode ${String(razorpay.mode||'unconfigured').toUpperCase()} | Webhook ${razorpay.webhook_ready?'READY':'MISSING'}`,
  `Cashfree: ${cashfree.ready?'READY':'NOT READY'} | Mode ${String(cashfree.mode||'unconfigured').toUpperCase()} | Webhook ${cashfree.webhook_ready?'READY':'MISSING'}`,
  `Cashfree API: ${cashfree.base_url_host||'-'} | Version ${cashfree.api_version||'-'}`,
  razorpay.ready&&cashfree.ready
   ?'Production payment providers are configured for live add-funds and payout flows.'
   :'One or more live payment providers are not fully configured. Real payments or payouts may fail until all READY checks pass.',
 ].join('\n');
}
function renderPayments(){
 const cb=document.getElementById('currentBalance');
 const withdrawableBalanceCard=document.getElementById('withdrawableBalanceCard');
 const lp=document.getElementById('lastPayment');
 const ld=document.getElementById('lastPaymentDate');
 const pt=document.getElementById('payoutThresholdText');
 const feeHint=document.getElementById('paymentFeeHint');
 const withdrawHint=document.getElementById('withdrawHint');
 const defaultPayoutMethodHint=document.getElementById('defaultPayoutMethodHint');
 const paymentIntegrityHeadline=document.getElementById('paymentIntegrityHeadline');
 const paymentIntegritySubtle=document.getElementById('paymentIntegritySubtle');
 const paymentSettlementBox=document.getElementById('paymentSettlementBox');
 const paymentIntegrityBox=document.getElementById('paymentIntegrityBox');
 const paymentGatewayDiagnostics=document.getElementById('paymentGatewayDiagnostics');
 const paymentGatewayDiagnosticsHint=document.getElementById('paymentGatewayDiagnosticsHint');
 const transactionsMeta=document.getElementById('transactionsMeta');
 const addFundsBtn=document.getElementById('addFundsBtn');
 const withdrawBtn=document.getElementById('withdrawBtn');
 const spendable=Number(state.payments.spendable_balance??state.payments.current_balance??0);
 const withdrawable=Number(state.payments.withdrawable_balance??0);
 const adCredit=Number(state.payments.ad_credit_balance??0);
 const integrity=state.payments.integrity&&typeof state.payments.integrity==='object'?state.payments.integrity:{};
 const defaultMethod=state.payments.default_method&&typeof state.payments.default_method==='object'?state.payments.default_method:null;
 const razorpayReady=Boolean(state.payments?.provider_diagnostics?.razorpay?.ready);
 const cashfreeReady=Boolean(state.payments?.provider_diagnostics?.cashfree?.ready);
 const beneficiaryLinked=Boolean(defaultMethod?.cashfree_beneficiary_id);
 const payoutReady=cashfreeReady&&Boolean(defaultMethod)&&beneficiaryLinked;
 if(cb)cb.textContent=inr(spendable);
 if(withdrawableBalanceCard)withdrawableBalanceCard.textContent=inr(withdrawable);
 if(lp)lp.textContent=inr(state.payments.last_transaction?.amount||0);
 if(ld)ld.textContent=formatDate(state.payments.last_transaction?.created_at);
 if(pt)pt.textContent=`Withdrawable: ${inr(withdrawable)} | Ad Credit: ${inr(adCredit)} | Threshold: ${inr(state.payments.payout_threshold||100)}`;
 const withdrawalPct=(Number(state.payments.withdrawal_maintenance_rate||0)*100).toFixed(0);
 if(feeHint)feeHint.textContent=`Withdrawal fee: ${withdrawalPct}% (currently zero). Add-funds orders expire automatically if unpaid and remain visible in the ledger.`;
 if(withdrawHint)withdrawHint.textContent=
  !defaultMethod
   ?`Add and set a default payout method before withdrawing. Minimum withdrawal ${inr(state.payments.payout_threshold||100)} from withdrawable balance only.`
   :!beneficiaryLinked
    ?`Default payout method exists, but Cashfree beneficiary linking is still required before withdrawal can start. Minimum withdrawal ${inr(state.payments.payout_threshold||100)}.`
    :`Minimum withdrawal ${inr(state.payments.payout_threshold||100)} from withdrawable balance only. Ad credit remains spend-only.`;
 if(defaultPayoutMethodHint){
  defaultPayoutMethodHint.textContent=!defaultMethod
   ?'No default payout method configured yet.'
   :`${String(defaultMethod.type||'METHOD').toUpperCase()} default for ${defaultMethod.account_holder||'-'} | Cashfree ${defaultMethod.cashfree_beneficiary_id?'linked':'not linked'}`;
 }
 if(paymentIntegrityHeadline)paymentIntegrityHeadline.textContent=Boolean(integrity.requires_manual_review)?'Review Needed':'Ledger Matched';
 if(paymentIntegritySubtle)paymentIntegritySubtle.textContent=`Wallet ${integrity.wallet?.matches?'matched':'review'} | Ad credit ${integrity.ad_credit?.matches?'matched':'review'} | Pending deposits ${Number(integrity.pending_deposits||0)} | Expired unpaid ${Number(integrity.expired_deposits||0)} | Pending withdrawals ${Number(integrity.pending_withdrawals||0)}`;
 if(paymentSettlementBox)paymentSettlementBox.textContent=formatSettlementProtection(state.payments);
 if(paymentIntegrityBox)paymentIntegrityBox.textContent=formatLedgerIntegrity(integrity);
 if(paymentGatewayDiagnostics)paymentGatewayDiagnostics.textContent=formatPaymentProviderDiagnostics(state.payments.provider_diagnostics);
 if(paymentGatewayDiagnosticsHint){
  paymentGatewayDiagnosticsHint.textContent=razorpayReady&&cashfreeReady
   ?payoutReady
    ?'Razorpay and Cashfree are configured for live production traffic, and withdrawals are ready on the default payout method.'
    :'Gateway configuration is live, but withdrawals still need a default payout method linked to a Cashfree beneficiary.'
   :'Live gateway readiness is incomplete. Review missing provider or webhook configuration before going fully live.';
 }
 if(addFundsBtn instanceof HTMLButtonElement){
  addFundsBtn.disabled=!razorpayReady;
  addFundsBtn.title=razorpayReady?'':'Razorpay production setup is not ready.';
 }
 if(withdrawBtn instanceof HTMLButtonElement){
  withdrawBtn.disabled=!payoutReady;
  withdrawBtn.title=
   payoutReady?'':
   !cashfreeReady?'Cashfree production setup is not ready.':
   !defaultMethod?'Set a default payout method first.':
   'Cashfree beneficiary must be linked before withdrawal.';
 }
 const tb=document.getElementById('transactionsBody');
 if(tb){
  const items=state.payments.transactions||[];
  if(transactionsMeta)transactionsMeta.textContent=`Showing latest ${items.length} ledger row(s). Unpaid add-funds rows auto-expire after ${paymentOrderExpiryWindowMinutes()} minutes and remain visible for audit traceability.`;
  tb.innerHTML=DOMPurify.sanitize(!items.length?'<tr><td colspan="4" class="empty">No transactions yet.</td></tr>':items.map(x=>`<tr><td>${esc(formatDate(x.created_at))}</td><td>${esc(transactionDescription(x))}</td><td>${String(x.currency||'INR').toUpperCase()==='INR'?`INR ${esc(Number(x.amount||0).toFixed(2))}`:`${esc(String(x.currency).toUpperCase())} ${esc(Number(x.amount||0).toFixed(2))}`}</td><td>${pill(x.status||'PENDING')}</td></tr>`).join(''));
 }
 const list=document.getElementById('paymentMethodsList');
 if(list){
  const m=state.payments.methods||[];
  list.innerHTML=DOMPurify.sanitize(!m.length?'<div class="empty-state"><strong>No payment methods added.</strong><p class="subtle">Add a verified bank account or UPI ID, then mark one method as default so Cashfree withdrawals can be automated safely.</p></div>':m.map(x=>`<div class="payment-method-card"><p class="payment-method-title">${esc(x.account_holder)} - ${esc(x.type==='UPI'?`UPI: ${x.upi_id||'-'}`:`Bank: ****${x.account_number_last4||'----'} (${x.ifsc||'-'})`)} ${x.is_default?'<strong>(Default)</strong>':''}</p><p class="subtle">Phone: ${esc(x.contact_phone||'-')} | Cashfree: ${x.cashfree_beneficiary_id?`Linked (${esc(x.cashfree_beneficiary_id)})`:'Not linked'}</p><div class="action-row">${x.is_default?'':`<button class="btn btn-light" type="button" data-action="make-default-method" data-id="${esc(x.id)}">Make Default</button>`}<button class="btn btn-light" type="button" data-action="delete-method" data-id="${esc(x.id)}">Delete</button></div></div>`).join(''));
 }
 annotateResponsiveTables();
}

async function loadPayments(){const [s,t,m,d]=await Promise.all([request('/api/payments/summary'),request('/api/payments/transactions?limit=20&page=1'),request('/api/payments/methods'),request('/api/payments/provider-diagnostics')]);const summary=extractData(s)||{};const transactions=extractData(t)||{};const methods=extractData(m)||[];const diagnostics=extractData(d)||{};state.payments={...state.payments,...summary,transactions:transactions.transactions||[],methods,provider_diagnostics:diagnostics};renderPayments();}
async function reconcilePaymentsSilently(){try{return extractData(await request('/api/payments/reconcile',{method:'POST'}))||null;}catch{return null;}}
function reconcileSummaryText(summary){if(!summary||typeof summary!=='object')return 'Reconciliation completed.';return `Checked: ${Number(summary.checked||0)} | Credited: ${Number(summary.settled||0)} | Already settled: ${Number(summary.already_settled||0)} | Expired unpaid: ${Number(summary.expired||0)} | Marked failed: ${Number(summary.failed_marked||0)} | Still pending: ${Number(summary.pending||0)} | Errors: ${Number(summary.errors||0)}`;}
let razorpaySdkLoaderPromise=null;
async function ensureRazorpaySdkLoaded(){
 if(typeof window==='undefined')throw new Error('Browser window is not available.');
 if(typeof window.Razorpay==='function')return;
 if(razorpaySdkLoaderPromise)return razorpaySdkLoaderPromise;
 razorpaySdkLoaderPromise=new Promise((resolve,reject)=>{
  const existing=document.querySelector('script[data-razorpay-sdk="1"]');
  if(existing instanceof HTMLScriptElement){
   existing.addEventListener('load',()=>resolve(),{once:true});
   existing.addEventListener('error',()=>reject(new Error('Unable to load Razorpay SDK.')), {once:true});
   return;
  }
  const script=document.createElement('script');
  script.src='/vendor/razorpay-checkout.js?v=20260312r2';
  script.async=true;
  script.dataset.razorpaySdk='1';
  script.onload=()=>resolve();
  script.onerror=()=>reject(new Error('Unable to load Razorpay SDK. Check CSP or network.'));
  document.head.appendChild(script);
 });
 return razorpaySdkLoaderPromise;
}

function bindPaymentsPage(){
 bindCommonLayout();
 const refreshPayments=async(options={silent:false,reconcile:false})=>{
  try{
   if(options.reconcile)await reconcilePaymentsSilently();
   await loadPayments();
  }catch(err){
   if(!options.silent)toast(errMsg(err));
  }
 };
 refreshPayments({silent:false,reconcile:true}).catch(()=>{});
 const paymentMethodForm=document.getElementById('paymentMethodForm');
 const paymentMethodType=document.getElementById('paymentMethodType');
 const paymentMethodBankFields=document.getElementById('paymentMethodBankFields');
 const paymentMethodUpiFields=document.getElementById('paymentMethodUpiFields');
 const withdrawAmountInput=document.getElementById('withdrawAmount');
 const normalizeWholeRupeeInput=(value)=>{
  const digitsOnly=String(value??'').replace(/[^\d]/g,'');
  return digitsOnly.replace(/^0+(?=\d)/,'');
 };
 const syncPaymentMethodType=()=>{
  const type=String(paymentMethodType instanceof HTMLSelectElement?paymentMethodType.value:'BANK').toUpperCase();
  const isUpi=type==='UPI';
  if(paymentMethodBankFields)paymentMethodBankFields.classList.toggle('hidden-panel',isUpi);
  if(paymentMethodUpiFields)paymentMethodUpiFields.classList.toggle('hidden-panel',!isUpi);
  const accountNumberInput=paymentMethodForm?.querySelector('input[name="account_number"]');
  const ifscInput=paymentMethodForm?.querySelector('input[name="ifsc"]');
  const upiInput=paymentMethodForm?.querySelector('input[name="upi_id"]');
  if(accountNumberInput instanceof HTMLInputElement)accountNumberInput.required=!isUpi;
  if(ifscInput instanceof HTMLInputElement)ifscInput.required=!isUpi;
  if(upiInput instanceof HTMLInputElement)upiInput.required=isUpi;
 };
 syncPaymentMethodType();
 paymentMethodType?.addEventListener('change',syncPaymentMethodType);
 if(withdrawAmountInput instanceof HTMLInputElement){
  const syncWithdrawAmountValue=()=>{
   const normalized=normalizeWholeRupeeInput(withdrawAmountInput.value);
   if(withdrawAmountInput.value!==normalized)withdrawAmountInput.value=normalized;
  };
  withdrawAmountInput.addEventListener('input',syncWithdrawAmountValue);
  withdrawAmountInput.addEventListener('blur',syncWithdrawAmountValue);
 }

 document.getElementById('paymentMethodsList')?.addEventListener('click',async(e)=>{const t=e.target;if(!(t instanceof HTMLElement))return;const id=t.dataset.id;if(!id)return;try{if(t.dataset.action==='make-default-method')await request(`/api/payments/methods/${encodeURIComponent(id)}/default`,{method:'PATCH'});if(t.dataset.action==='delete-method'){if(!confirm('Delete this payment method?'))return;await request(`/api/payments/methods/${encodeURIComponent(id)}`,{method:'DELETE'});}await loadPayments();}catch(err){toast(errMsg(err));}});
 paymentMethodForm?.addEventListener('submit',async(e)=>{
  e.preventDefault();
  const formEl=getFormFromEvent(e);
  if(!formEl)return;
  const v=formToObject(formEl);
  const type=String(v.type||'BANK').trim().toUpperCase();
  if(!['BANK','UPI'].includes(type)){toast('Invalid payment method type.');return;}
  const accountHolder=String(v.account_holder||'').trim();
  if(!accountHolder){toast('Account holder name is required.');return;}
  const phone=String(v.phone||'').trim();
  if(!/^\+?[1-9]\d{9,14}$/.test(phone)){toast('Phone format should be +919876543210');return;}
  const payload={type,account_holder:accountHolder,phone,is_default:isChecked(v.is_default)};
  if(type==='BANK'){
   const accountNumber=String(v.account_number||'').replace(/\s+/g,'');
   const ifsc=String(v.ifsc||'').trim().toUpperCase();
   if(!/^\d{8,20}$/.test(accountNumber)){toast('Bank account number should be 8-20 digits.');return;}
   if(!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)){toast('Invalid IFSC format. Use a real 11-character IFSC code.');return;}
   payload.account_number=accountNumber;
   payload.ifsc=ifsc;
  }else{
   const upiId=String(v.upi_id||'').trim();
   if(!/^[\w.\-]{2,}@[A-Za-z]{2,}$/i.test(upiId)){toast('Invalid UPI ID format. Use your real UPI handle.');return;}
   payload.upi_id=upiId;
  }
 try{
  await request('/api/payments/methods',{method:'POST',body:payload});
  safeFormReset(formEl);
  syncPaymentMethodType();
  await loadPayments();
  toast('Payment method added.');
 }catch(err){toast(errMsg(err));}
 });
 document.getElementById('syncPaymentsBtn')?.addEventListener('click',async()=>{try{const summary=await reconcilePaymentsSilently();await loadPayments();toast(reconcileSummaryText(summary));}catch(err){toast(errMsg(err));}});
 document.getElementById('addFundsBtn')?.addEventListener('click',async()=>{const amount=Number(document.getElementById('addAmount')?.value||0);if(!amount||amount<100)return toast('Minimum add funds amount is INR 100.');if(!Boolean(state.payments?.provider_diagnostics?.razorpay?.ready))return toast('Razorpay production configuration is not ready yet.');try{await ensureRazorpaySdkLoaded();if(typeof window.Razorpay!=='function')throw new Error('Razorpay SDK is unavailable.');const o=extractData(await request('/api/payments/create-order',{method:'POST',body:{amount,currency:'INR'}}));const expiryMinutes=Number(o.expires_in_minutes||paymentOrderExpiryWindowMinutes());const expiresText=o.expires_at?formatDate(o.expires_at):`${expiryMinutes} minutes`;toast(`Complete this add-funds payment before ${expiresText}. Unpaid orders auto-expire.`);const rzp=new window.Razorpay({key:o.key_id,amount:o.amount,currency:'INR',name:'ZynClick Network',description:'Add Funds',order_id:o.order_id,handler:async(res)=>{try{await request('/api/payments/verify',{method:'POST',body:{razorpay_order_id:res.razorpay_order_id,razorpay_payment_id:res.razorpay_payment_id,razorpay_signature:res.razorpay_signature}});toast('Payment verified and credited.');}catch(err){toast(`Payment received, but verification is pending: ${errMsg(err)}. Running reconciliation...`,'error');}const summary=await reconcilePaymentsSilently();await loadPayments();if(summary&&Number(summary.settled||0)>0)toast(`Reconciliation credited ${summary.settled} pending payment(s).`);},modal:{ondismiss:async()=>{const summary=await reconcilePaymentsSilently();if(summary&&Number(summary.settled||0)>0)toast(`Reconciliation credited ${summary.settled} pending payment(s).`);await loadPayments();}}});if(typeof rzp.on==='function'){rzp.on('payment.failed',async()=>{const summary=await reconcilePaymentsSilently();await loadPayments();toast(`Payment failed or cancelled. ${reconcileSummaryText(summary)}`);});}rzp.open();}catch(err){toast(errMsg(err));}});
 document.getElementById('withdrawBtn')?.addEventListener('click',async()=>{
  const rawAmount=withdrawAmountInput instanceof HTMLInputElement?normalizeWholeRupeeInput(withdrawAmountInput.value):'';
  if(withdrawAmountInput instanceof HTMLInputElement&&withdrawAmountInput.value!==rawAmount)withdrawAmountInput.value=rawAmount;
  if(!/^\d+$/.test(rawAmount))return toast('Withdrawal amount must be a whole INR number like 101, 102, or 103.');
  const amount=Number(rawAmount);
  const minimum=Number(state.payments.payout_threshold||100);
  const withdrawable=Number(state.payments.withdrawable_balance||0);
  if(!Number.isFinite(amount)||amount<minimum)return toast(`Minimum withdrawal is ${inr(minimum)}.`);
  if(!Boolean(state.payments?.provider_diagnostics?.cashfree?.ready))return toast('Cashfree production payout configuration is not ready yet.');
  const button=document.getElementById('withdrawBtn');
  if(button?.disabled)return;
  const storageKey='zynclick:withdrawal:'+String(state.user?.id||'account')+':'+amount;
  let attempt;
  try{
   attempt=sessionStorage.getItem(storageKey);
   if(!attempt&&amount>withdrawable)return toast(`Insufficient withdrawable balance. Available: ${inr(withdrawable)}.`);
   if(!attempt){attempt=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');sessionStorage.setItem(storageKey,attempt);}
  }catch{return toast('Secure withdrawal retry storage is unavailable.');}
  if(button)button.disabled=true;
  try{
   const response=extractData(await request('/api/payments/withdraw',{method:'POST',body:{amount},headers:{'Idempotency-Key':attempt}}));
   sessionStorage.removeItem(storageKey);
   const requested=Number(response?.requested_amount||amount);
   const fee=Number(response?.maintenance_fee||0);
   const net=Number(response?.net_payout||Math.max(0,requested-fee));
   const payoutState=String(response?.payout_state||'PENDING').toUpperCase();
   const payoutStatus=String(response?.payout_status||'PENDING');
   const feeText=fee>0?`, Fee ${inr(fee)}`:', Fee INR 0.00';
   toast(`Withdrawal ${payoutState}. Requested ${inr(requested)}${feeText}, Net ${inr(net)}. Provider: ${payoutStatus}.`);
   if(withdrawAmountInput instanceof HTMLInputElement)withdrawAmountInput.value='';
   await loadPayments();
  }catch(err){toast(errMsg(err)+' Retry this amount to check the same withdrawal.');}
  finally{if(button)button.disabled=false;}
 });
 startPageAutoRefresh(()=>refreshPayments({silent:true,reconcile:false}));
}

function bindPublisherUnitReport(){
 const panel=document.getElementById('publisherUnitReport');
 const body=document.getElementById('publisherUnitReportBody');
 const hint=document.getElementById('publisherUnitReportHint');
 const prev=document.getElementById('publisherUnitReportPrev');
 const next=document.getElementById('publisherUnitReportNext');
 const refresh=document.getElementById('publisherUnitReportRefresh');
 const range=document.getElementById('dateRangeSelect');
 if(!panel||!body||normalizeRole(state.user?.role)!=='PUBLISHER')return;
 panel.hidden=false;
 let cursors=[null], page=0, nextCursor=null, asOf=null, sequence=0;
 const load=async()=>{
  const current=++sequence;
  const days=Number(range?.value||30);
  const query=new URLSearchParams({days:String(days),limit:'25'});
  if(cursors[page])query.set('after',cursors[page]);
  if(asOf)query.set('as_of',asOf);
  if(prev)prev.disabled=true;
  if(next)next.disabled=true;
  if(hint)hint.textContent='Loading ad-unit performance...';
  try{
   const data=extractData(await request('/api/publishers/reports/ad-units?'+query.toString()));
   if(current!==sequence)return;
   asOf=data.end;
   nextCursor=data.next_cursor||null;
   body.replaceChildren();
   for(const unit of Array.isArray(data.rows)?data.rows:[]){
    const row=document.createElement('tr');
    const values=[
     String(unit.name||'Unnamed')+(unit.is_archived?' (archived)':''),
     unit.publisher?.domain||'-',Number(unit.impressions||0).toLocaleString(),
     Number(unit.clicks||0).toLocaleString(),Number(unit.ctr||0).toFixed(2)+'%',
     inr(Number(unit.ecpm||0)),inr(Number(unit.revenue||0)),inr(Number(unit.platform_fee||0))
    ];
    for(const value of values){const cell=document.createElement('td');cell.textContent=String(value);row.append(cell);}
    body.append(row);
   }
   if(!body.children.length){
    const row=document.createElement('tr');const cell=document.createElement('td');
    cell.colSpan=8;cell.className='empty';cell.textContent='No ad units found.';row.append(cell);body.append(row);
   }
   if(hint)hint.textContent='Page '+(page+1)+' | UTC reporting window';
  }catch(err){
   if(current!==sequence)return;
   nextCursor=null;body.replaceChildren();
   if(hint)hint.textContent='Unable to load ad-unit performance. '+errMsg(err);
  }finally{
   if(current===sequence){if(prev)prev.disabled=page===0;if(next)next.disabled=!nextCursor;}
  }
 };
 const reset=()=>{cursors=[null];page=0;nextCursor=null;asOf=null;load();};
 prev?.addEventListener('click',()=>{if(page>0){page--;load();}});
 next?.addEventListener('click',()=>{if(nextCursor){cursors[page+1]=nextCursor;page++;load();}});
 refresh?.addEventListener('click',reset);
 range?.addEventListener('change',reset);
 reset();
}

function renderReportDiagnostics(diagnostics,isAdvertiser){
 const hint=document.getElementById('reportDiagnosticsHint');
 const panel=document.getElementById('reportDiagnostics');
 if(!hint||!panel)return;
 panel.replaceChildren();
 if(diagnostics?.status!=='ready'){
  hint.textContent='At least four consecutive completed UTC days are needed for a comparison.';
  return;
 }
 hint.textContent=`Compares ${diagnostics.window_days} completed UTC days from ${diagnostics.previous_start} with ${diagnostics.current_start} through ${diagnostics.current_end}. Applies to the full date range.`;
 const labels={traffic:'Impressions',ctr:'Click-through rate',value:isAdvertiser?'Spend':'Publisher revenue'};
 const insights=Array.isArray(diagnostics.insights)?diagnostics.insights:[];
 if(!insights.length){const message=document.createElement('p');message.className='muted';message.textContent='No changes detected under the current thresholds.';panel.append(message);}
 for(const insight of insights){
  if(!Object.prototype.hasOwnProperty.call(labels,insight.metric)||!Number.isFinite(insight.change_percent))continue;
  const card=document.createElement('article');card.className='insight-card';
  const title=document.createElement('strong');title.textContent=`${labels[insight.metric]} ${insight.change_percent>0?'+':''}${insight.change_percent.toFixed(1)}%`;
  const detail=document.createElement('p');detail.textContent=[insight.explanation,insight.recommendation].filter(Boolean).join(' ');
  card.append(title,detail);panel.append(card);
 }
}

function bindReportsPage(){
 bindCommonLayout();
 bindPublisherUnitReport();
 const currentRole=normalizeRole(state.user?.role);
 if(currentRole==='PUBLISHER')window.ZynPublisherInventoryReport?.activate();
 const isAdvertiserReport=currentRole==='ADVERTISER';
 const portfolioButton=document.getElementById('exportPortfolioBtn');
 const portfolioStatus=document.getElementById('portfolioExportStatus');
 if(portfolioButton&&isAdvertiserReport){
  portfolioButton.hidden=false;
  portfolioButton.addEventListener('click',async()=>{
   const days=Number(document.getElementById('dateRangeSelect')?.value||30);
   const columns=['id','title','status','billing_model','budget','spent','impressions','clicks','billed','ctr_percent','ecpm'];
   const headings=['campaign_id','title','status','billing_model','budget','lifetime_spent','impressions','clicks','period_billed','ctr_percent','ecpm'];
   const cell=value=>{
    let text=String(value??'');
    if(typeof value==='string'&&/^[\s]*[=+@\-\t\r]/.test(text))text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
   };
   const lines=[headings.map(cell).join(',')];
   const seen=new Set();
   let cursor=null,asOf=null,count=0;
   portfolioButton.disabled=true;
   try{
    do{
     const params=new URLSearchParams({days:String(days),limit:'100'});
     if(cursor)params.set('after',cursor);
     if(asOf)params.set('as_of',asOf);
     const report=extractData(await request('/api/analytics/portfolio?'+params.toString()));
     if(!report||!Array.isArray(report.rows)||!report.period?.end)throw new Error('Invalid portfolio response.');
     asOf=asOf||report.period.end;
     for(const row of report.rows)lines.push(columns.map(key=>cell(row[key])).join(','));
     count+=report.rows.length;
     if(portfolioStatus)portfolioStatus.textContent=`Preparing export (${count.toLocaleString()} campaigns)…`;
     cursor=report.next_cursor;
     if(cursor&&seen.has(cursor))throw new Error('Portfolio pagination stopped advancing.');
     if(cursor)seen.add(cursor);
     if(count>=10000&&cursor)throw new Error('Export exceeds 10,000 campaigns. Use the paginated portfolio API.');
    }while(cursor);
    const url=URL.createObjectURL(new Blob([lines.join('\r\n')+'\r\n'],{type:'text/csv;charset=utf-8'}));
    const link=document.createElement('a');
    link.href=url;link.download='campaign-portfolio.csv';document.body.appendChild(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    if(portfolioStatus)portfolioStatus.textContent=`Exported ${count.toLocaleString()} campaigns.`;
   }catch(error){
    if(portfolioStatus)portfolioStatus.textContent=error instanceof Error?error.message:'Portfolio export failed.';
   }finally{portfolioButton.disabled=false;}
  });
 }
 const valueLabel=isAdvertiserReport?'Cost':'Revenue';
 const dateRangeSelect=document.getElementById('dateRangeSelect');
 const reportSortSelect=document.getElementById('reportSortSelect');
 const reportQualityFilter=document.getElementById('reportQualityFilter');
 const minImpressionsFilter=document.getElementById('minImpressionsFilter');
 const minRevenueFilter=document.getElementById('minRevenueFilter');
 const reportDateSearch=document.getElementById('reportDateSearch');
 const activeDaysOnlyFilter=document.getElementById('activeDaysOnlyFilter');
 const resetReportFiltersBtn=document.getElementById('resetReportFiltersBtn');
 const exportReportBtn=document.getElementById('exportReportBtn');
 const reportFilterHint=document.getElementById('reportFilterHint');
 const reportsTableBody=document.getElementById('reportsTableBody');
 const reportSummary=document.getElementById('reportSummary');
 const reportInsights=document.getElementById('reportInsights');
 const reportTrendChart=document.getElementById('reportTrendChart');
 const reportSummaryHint=document.getElementById('reportSummaryHint');
 const reportNarrative=document.getElementById('reportNarrative');
 let visibleRows=[];

 if(reportSortSelect instanceof HTMLSelectElement){
  const valueSortOption=reportSortSelect.querySelector('option[value="REVENUE_DESC"]');
  if(valueSortOption)valueSortOption.textContent=`${valueLabel}: High to Low`;
 }

 const asNumber=(value,fallback=0)=>{const parsed=Number(value);return Number.isFinite(parsed)?parsed:fallback;};
 const csvCell=(value)=>{
  const raw=String(value??'');
  if(/[",\r\n]/.test(raw))return `"${raw.replace(/"/g,'""')}"`;
  return raw;
 };
 const classifyQuality=(row)=>{const impressions=asNumber(row?.impressions,0);const ctr=asNumber(row?.ctr,0);if(impressions<=0)return 'NO_TRAFFIC';if(ctr>=1.5)return 'HIGH_CTR';if(ctr>=0.5)return 'STABLE';return 'LOW_CTR';};
 const qualityLabel=(quality)=>{if(quality==='HIGH_CTR')return 'High CTR';if(quality==='STABLE')return 'Stable';if(quality==='LOW_CTR')return 'Low CTR';if(quality==='NO_TRAFFIC')return 'No Traffic';return 'All';};
 const hasTraffic=(row)=>asNumber(row?.impressions,0)>0||asNumber(row?.clicks,0)>0;
 const totalsFromRows=(rows)=>{const impressions=rows.reduce((sum,row)=>sum+asNumber(row?.impressions,0),0);const clicks=rows.reduce((sum,row)=>sum+asNumber(row?.clicks,0),0);const revenue=Number(rows.reduce((sum,row)=>sum+asNumber(row?.revenue,0),0).toFixed(2));const ctr=impressions>0?(clicks/impressions)*100:0;const ecpm=impressions>0?(revenue/impressions)*1000:0;return {impressions,clicks,revenue,ctr,ecpm};};
 const sortRows=(rows,sortBy)=>{const list=[...rows];if(sortBy==='DATE_ASC')return list.sort((a,b)=>String(a.date||'').localeCompare(String(b.date||'')));if(sortBy==='IMPRESSIONS_DESC')return list.sort((a,b)=>asNumber(b.impressions,0)-asNumber(a.impressions,0));if(sortBy==='CLICKS_DESC')return list.sort((a,b)=>asNumber(b.clicks,0)-asNumber(a.clicks,0));if(sortBy==='CTR_DESC')return list.sort((a,b)=>asNumber(b.ctr,0)-asNumber(a.ctr,0));if(sortBy==='ECPM_DESC')return list.sort((a,b)=>asNumber(b.ecpm,0)-asNumber(a.ecpm,0));if(sortBy==='REVENUE_DESC')return list.sort((a,b)=>asNumber(b.revenue,0)-asNumber(a.revenue,0));return list.sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));};

 const renderSummaryAndInsights=(rows,allRows)=>{
  if(!reportSummary)return;
  const totals=totalsFromRows(rows);
  const activeDays=rows.filter(hasTraffic).length;
  const avgRevenuePerDay=rows.length?totals.revenue/rows.length:0;
  const avgImpressionsPerDay=rows.length?totals.impressions/rows.length:0;
  const avgClicksPerDay=rows.length?totals.clicks/rows.length:0;
  const summary=state.report&&typeof state.report==='object'&&state.report.summary&&typeof state.report.summary==='object'?state.report.summary:{};
  const overallImpressions=asNumber(summary.impressions,0);
  const overallClicks=asNumber(summary.clicks,0);
  const overallCtr=asNumber(summary.ctr,0);
  const overallEcpm=asNumber(summary.ecpm,0);
  const overallValue=asNumber(summary.revenue,0);
  const advertiserCards=isAdvertiserReport?`<article class="kpi-card"><small>Total Budget</small><strong>INR ${esc(asNumber(summary.total_budget,0).toFixed(2))}</strong></article><article class="kpi-card"><small>Total Spent</small><strong>INR ${esc(asNumber(summary.total_spent,0).toFixed(2))}</strong></article><article class="kpi-card"><small>Remaining Budget</small><strong>INR ${esc(asNumber(summary.total_remaining,0).toFixed(2))}</strong></article><article class="kpi-card"><small>Campaign States</small><strong>A:${esc(String(asNumber(summary.active_campaigns,0)))} | P:${esc(String(asNumber(summary.pending_campaigns,0)))} | C:${esc(String(asNumber(summary.completed_campaigns,0)))}</strong></article>`:'';
  reportSummary.innerHTML=DOMPurify.sanitize(`<article class="kpi-card"><small>Overall Impressions</small><strong>${esc(overallImpressions.toLocaleString())}</strong></article><article class="kpi-card"><small>Overall Clicks</small><strong>${esc(overallClicks.toLocaleString())}</strong></article><article class="kpi-card"><small>Overall CTR</small><strong>${esc(overallCtr.toFixed(2))}%</strong></article><article class="kpi-card"><small>Overall eCPM</small><strong>INR ${esc(overallEcpm.toFixed(2))}</strong></article><article class="kpi-card"><small>Overall ${esc(valueLabel)}</small><strong>INR ${esc(overallValue.toFixed(2))}</strong></article><article class="kpi-card"><small>Visible Impressions</small><strong>${esc(totals.impressions.toLocaleString())}</strong></article><article class="kpi-card"><small>Visible Clicks</small><strong>${esc(totals.clicks.toLocaleString())}</strong></article><article class="kpi-card"><small>Visible CTR</small><strong>${esc(totals.ctr.toFixed(2))}%</strong></article><article class="kpi-card"><small>Visible eCPM</small><strong>INR ${esc(totals.ecpm.toFixed(2))}</strong></article><article class="kpi-card"><small>Visible ${esc(valueLabel)}</small><strong>INR ${esc(totals.revenue.toFixed(2))}</strong></article><article class="kpi-card"><small>Active Days</small><strong>${esc(String(activeDays))} / ${esc(String(rows.length))}</strong></article>${advertiserCards}`);

  const topRevenueDay=rows.reduce((best,row)=>{if(!best)return row;return asNumber(row?.revenue,0)>asNumber(best?.revenue,0)?row:best;},null);
  const topCtrDay=rows.filter((row)=>asNumber(row?.impressions,0)>0).reduce((best,row)=>{if(!best)return row;return asNumber(row?.ctr,0)>asNumber(best?.ctr,0)?row:best;},null);
  const lowCtrDays=rows.filter((row)=>classifyQuality(row)==='LOW_CTR').length;
  const noTrafficDays=rows.filter((row)=>classifyQuality(row)==='NO_TRAFFIC').length;
  if(reportInsights){
   reportInsights.innerHTML=DOMPurify.sanitize(`<article class="insight-card"><span class="insight-label">Best ${esc(valueLabel)} Day</span><strong>${esc(topRevenueDay?.date||'-')}</strong><p>${topRevenueDay?`${esc(valueLabel)} ${inr(topRevenueDay.revenue)} with ${esc(asNumber(topRevenueDay.impressions,0).toLocaleString())} impressions.`:`No ${esc(valueLabel.toLowerCase())} data in current filter.`}</p></article><article class="insight-card"><span class="insight-label">Best CTR Day</span><strong>${esc(topCtrDay?.date||'-')}</strong><p>${topCtrDay?`CTR ${esc(asNumber(topCtrDay.ctr,0).toFixed(2))}% with ${esc(asNumber(topCtrDay.clicks,0).toLocaleString())} clicks.`:'No CTR data available in current filter.'}</p></article><article class="insight-card"><span class="insight-label">How To Read</span><strong>Daily Performance Context</strong><p>Avg/day: ${esc(avgImpressionsPerDay.toFixed(0))} impressions, ${esc(avgClicksPerDay.toFixed(1))} clicks, INR ${esc(avgRevenuePerDay.toFixed(2))} ${esc(valueLabel.toLowerCase())}. Low CTR days: ${esc(String(lowCtrDays))}, No traffic days: ${esc(String(noTrafficDays))}.</p></article>`);
  }
  if(reportTrendChart){
   const trendRows=[...rows].sort((a,b)=>String(a?.date||'').localeCompare(String(b?.date||''))).slice(-14);
   const maxValue=trendRows.reduce((max,row)=>Math.max(max,asNumber(row?.revenue,0)),0);
   reportTrendChart.innerHTML=DOMPurify.sanitize(!trendRows.length?'<p class="muted">No trend chart available for current filters.</p>':trendRows.map((row)=>{const value=asNumber(row?.revenue,0);const height=maxValue>0?Math.max(12,(value/maxValue)*100):12;return `<article class="trend-bar-card"><span class="trend-bar" style="--trend-h:${height.toFixed(2)}%"></span><strong>${esc(row.date||'-')}</strong><small>INR ${esc(value.toFixed(2))}</small></article>`;}).join(''));
  }

  if(reportSummaryHint){
   const coverage=allRows.length?((rows.length/allRows.length)*100):0;
   reportSummaryHint.textContent=rows.length===allRows.length?`Showing all ${allRows.length} day(s) from selected range.`:`Showing ${rows.length} of ${allRows.length} day(s) after filters (${coverage.toFixed(1)}% coverage).`;
  }
  if(reportNarrative){
   if(!rows.length){
    reportNarrative.textContent='No billable activity was recorded for the current filters.';
   }else{
    const chronological=[...rows].sort((a,b)=>String(a?.date||'').localeCompare(String(b?.date||'')));
    const first=chronological[0]||rows[0];
    const last=chronological[chronological.length-1]||rows[rows.length-1];
    const firstImpressions=asNumber(first?.impressions,0);
    const lastImpressions=asNumber(last?.impressions,0);
    const impressionDelta=lastImpressions-firstImpressions;
    const direction=impressionDelta>0?'increased':impressionDelta<0?'decreased':'stayed flat';
    reportNarrative.textContent=`Over the visible period, ${esc(valueLabel)} is INR ${totals.revenue.toFixed(2)} from ${totals.impressions.toLocaleString()} billable impressions and ${totals.clicks.toLocaleString()} clicks. Daily impression volume ${direction} from ${firstImpressions.toLocaleString()} to ${lastImpressions.toLocaleString()} between ${first?.date||'-'} and ${last?.date||'-'}.`;
   }
  }
 };

 const renderTable=(rows)=>{
  if(!reportsTableBody)return;
  if(!rows.length){reportsTableBody.innerHTML=DOMPurify.sanitize('<tr><td colspan="7" class="empty">No data available for selected filters.</td></tr>');annotateResponsiveTables();return;}
  reportsTableBody.innerHTML=DOMPurify.sanitize(rows.map((x)=>{const quality=classifyQuality(x);return `<tr><td>${esc(x.date)}</td><td>${esc(asNumber(x.impressions,0).toLocaleString())}</td><td>${esc(asNumber(x.clicks,0).toLocaleString())}</td><td>${esc(asNumber(x.ctr,0).toFixed(2))}%</td><td>INR ${esc(asNumber(x.ecpm,0).toFixed(2))}</td><td>INR ${esc(asNumber(x.revenue,0).toFixed(2))}</td><td><span class="quality-badge ${quality.toLowerCase()}">${esc(qualityLabel(quality))}</span></td></tr>`;}).join(''));
  annotateResponsiveTables();
 };

 const applyFiltersAndRender=()=>{
  const allRows=Array.isArray(state.report?.daily)?state.report.daily:[];
  const dateQuery=String(reportDateSearch?.value||'').trim().toLowerCase();
  const minImpressions=Math.max(0,asNumber(minImpressionsFilter?.value,0));
  const minRevenue=Math.max(0,asNumber(minRevenueFilter?.value,0));
  const selectedQuality=String(reportQualityFilter?.value||'ALL');
  const activeOnly=Boolean(activeDaysOnlyFilter?.checked);
  let rows=[...allRows].filter((row)=>{
   const impressions=asNumber(row?.impressions,0);
   const revenue=asNumber(row?.revenue,0);
   const quality=classifyQuality(row);
   if(dateQuery&&!String(row?.date||'').toLowerCase().includes(dateQuery))return false;
   if(impressions<minImpressions)return false;
   if(revenue<minRevenue)return false;
   if(activeOnly&&!hasTraffic(row))return false;
   if(selectedQuality!=='ALL'&&quality!==selectedQuality)return false;
   return true;
  });
  rows=sortRows(rows,String(reportSortSelect?.value||'DATE_DESC'));
  visibleRows=rows;
  renderSummaryAndInsights(rows,allRows);
  renderTable(rows);
  if(reportFilterHint){
   const sortText=reportSortSelect instanceof HTMLSelectElement&&reportSortSelect.selectedOptions.length>0?reportSortSelect.selectedOptions[0].text:'Date: Newest First';
   reportFilterHint.textContent=`Visible days: ${rows.length}/${allRows.length} | Quality: ${qualityLabel(selectedQuality)} | Min impressions: ${minImpressions} | Min ${valueLabel.toLowerCase()}: INR ${minRevenue.toFixed(2)} | ${activeOnly?'Active days only':'All days'} | Sort: ${sortText}`;
  }
 };

 const load=async(silent=false)=>{
  const days=asNumber(dateRangeSelect?.value,30);
  try{
   const endpoints=isAdvertiserReport?['/api/campaigns/reports','/api/publishers/reports']:['/api/publishers/reports','/api/campaigns/reports'];
   let report=null;
   let lastError=null;
   for(const endpoint of endpoints){
    try{
     const payload=extractData(await request(`${endpoint}?days=${encodeURIComponent(days)}`));
     if(payload&&typeof payload==='object'){
      report=payload;
      break;
     }
    }catch(err){
     lastError=err;
    }
   }
   if(!report&&lastError)throw lastError;
   state.report=report&&typeof report==='object'?report:{period_days:days,summary:{impressions:0,clicks:0,ctr:0,ecpm:0,revenue:0},daily:[]};
   renderReportDiagnostics(state.report.diagnostics,isAdvertiserReport);
   if(!Array.isArray(state.report?.daily))state.report.daily=[];
   if(!state.report.summary||typeof state.report.summary!=='object')state.report.summary={impressions:0,clicks:0,ctr:0,ecpm:0,revenue:0};
   applyFiltersAndRender();
  }catch(err){
   if(!silent)toast(errMsg(err));
  }
 };

 dateRangeSelect?.addEventListener('change',load);
 reportSortSelect?.addEventListener('change',applyFiltersAndRender);
 reportQualityFilter?.addEventListener('change',applyFiltersAndRender);
 activeDaysOnlyFilter?.addEventListener('change',applyFiltersAndRender);
 minImpressionsFilter?.addEventListener('input',applyFiltersAndRender);
 minRevenueFilter?.addEventListener('input',applyFiltersAndRender);
 reportDateSearch?.addEventListener('input',applyFiltersAndRender);
 minImpressionsFilter?.addEventListener('change',applyFiltersAndRender);
 minRevenueFilter?.addEventListener('change',applyFiltersAndRender);
 reportDateSearch?.addEventListener('change',applyFiltersAndRender);

 resetReportFiltersBtn?.addEventListener('click',()=>{
  if(reportSortSelect instanceof HTMLSelectElement)reportSortSelect.value='DATE_DESC';
  if(reportQualityFilter instanceof HTMLSelectElement)reportQualityFilter.value='ALL';
  if(minImpressionsFilter instanceof HTMLInputElement)minImpressionsFilter.value='';
  if(minRevenueFilter instanceof HTMLInputElement)minRevenueFilter.value='';
  if(reportDateSearch instanceof HTMLInputElement)reportDateSearch.value='';
  if(activeDaysOnlyFilter instanceof HTMLInputElement)activeDaysOnlyFilter.checked=false;
  applyFiltersAndRender();
 });

 exportReportBtn?.addEventListener('click',()=>{
  const rows=visibleRows||[];
  if(!rows.length){toast('No report data to export for current filters.');return;}
  const valueColumn=isAdvertiserReport?'cost':'revenue';
  const header=['date','impressions','clicks','ctr_percent','ecpm_inr',`${valueColumn}_inr`,'quality'];
  const body=rows.map((x)=>[
   csvCell(x.date),
   csvCell(asNumber(x.impressions,0)),
   csvCell(asNumber(x.clicks,0)),
   csvCell(asNumber(x.ctr,0).toFixed(2)),
   csvCell(asNumber(x.ecpm,0).toFixed(2)),
   csvCell(asNumber(x.revenue,0).toFixed(2)),
   csvCell(classifyQuality(x)),
  ].join(',')).join('\\n');
  downloadTextFile(`zynclick-report-${Date.now()}.csv`,`\uFEFF${header.join(',')}\\n${body}`,'text/csv;charset=utf-8');
  toast('Filtered CSV exported.');
 });

 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function ensureAdminUserProfileModal(){
 let modal=document.getElementById('adminUserProfileModal');
 if(modal instanceof HTMLElement)return modal;
 modal=document.createElement('div');
 modal.id='adminUserProfileModal';
 modal.className='admin-profile-modal hidden';
 modal.innerHTML=`<div class="admin-profile-modal-backdrop" data-action="close-admin-profile"></div>
  <div class="admin-profile-modal-card" role="dialog" aria-modal="true" aria-labelledby="adminProfileTitle">
   <div class="admin-profile-modal-head">
    <h3 id="adminProfileTitle">${esc(translateUi('user_verification_profile','User Verification Profile'))}</h3>
    <button type="button" class="btn btn-light" data-action="close-admin-profile">${esc(translateUi('close','Close'))}</button>
   </div>
   <div id="adminUserProfileBody" class="admin-profile-modal-body"><p class="muted">Loading...</p></div>
  </div>`;
 document.body.appendChild(modal);
 modal.addEventListener('click',(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  if(target.dataset.action==='close-admin-profile')modal.classList.add('hidden');
 });
 document.addEventListener('keydown',(event)=>{
  if(event.key!=='Escape')return;
  if(modal.classList.contains('hidden'))return;
  modal.classList.add('hidden');
 });
 return modal;
}

function renderAdminUserProfileModal(payload){
 ADMIN_USER_PROFILE_CACHE=payload;
 const modal=ensureAdminUserProfileModal();
 const body=modal.querySelector('#adminUserProfileBody');
 if(!(body instanceof HTMLElement))return;
 const user=payload?.user||{};
 const summary=payload?.summary||{};
 const websites=Array.isArray(payload?.websites)?payload.websites:[];
 const campaignsRaw=Array.isArray(payload?.campaigns)?payload.campaigns:[];
 const liveCampaigns=campaignsRaw.filter((campaign)=>['PENDING','ACTIVE','PAUSED'].includes(String(campaign?.status||'').toUpperCase()));
 const historyCampaigns=campaignsRaw.filter((campaign)=>!['PENDING','ACTIVE','PAUSED'].includes(String(campaign?.status||'').toUpperCase()));
 const websiteCards=websites.map((site)=>{
  const adUnits=Array.isArray(site?.ad_units)?site.ad_units:[];
  const sitemapText=site?.sitemap_url?`<a href="${esc(site.sitemap_url)}" target="_blank" rel="noopener">${esc(site.sitemap_url)}</a>`:'-';
  const ruleList=adUnits.length
   ?`<div class="admin-profile-note-list">${adUnits.slice(0,4).map((unit)=>`<p>${esc(unit.name||'-')} · ${esc(unit.size||'-')} · ${esc(normalizePlatform(unit.platform||'WEB'))} · qty ${esc(unit.ads_per_page||1)} · ${unit.is_active?'active':'inactive'}</p>`).join('')}${adUnits.length>4?`<p>+${esc(adUnits.length-4)} more delivery rules</p>`:''}</div>`
   :'<p class="muted">No delivery rules connected yet.</p>';
  return `<article class="admin-profile-entity-card">
   <div class="admin-profile-entity-head">
    <div>
     <strong>${esc(site.domain||site.website_url||'-')}</strong>
     <p class="muted">${esc(site.website_url||'-')}</p>
    </div>
    ${pill(site.status||'PENDING')}
   </div>
   <div class="admin-profile-mini-grid">
    <div><span>Method</span><strong>${esc(site.verification_method||'-')}</strong></div>
    <div><span>Requested / day</span><strong>${esc(Number(site.requested_daily_ads||0).toLocaleString())}</strong></div>
    <div><span>Site code</span><strong>${esc(site.integration_code||'-')}</strong></div>
    <div><span>Verified</span><strong>${esc(formatDate(site.verified_at||site.final_verification_checked_at||site.created_at))}</strong></div>
   </div>
   <div class="check-grid admin-profile-tight-checks">${checkBadge('Domain',Boolean(site.domain_verified))}${checkBadge('Sitemap',Boolean(site.sitemap_policy_verified))}${checkBadge('Install',Boolean(site.integration_snippet_verified))}${checkBadge('Terms',Boolean(site.terms_accepted))}</div>
   <div class="admin-profile-link-stack">
    <div><span>Sitemap</span>${sitemapText}</div>
    <div><span>Terms</span><strong>${esc(site.terms_accepted?'Accepted':'Pending')}</strong><small>${esc(site.terms_version||'-')}</small></div>
    <div><span>Rules filled</span><strong>${esc(String(adUnits.length))}</strong></div>
   </div>
   ${ruleList}
  </article>`;
 }).join('');
 const renderCampaignCard=(campaign,showPreview=true)=>{
  const imageUrl=normalizeLocalAssetUrl(campaign?.image_url||'');
  const targetUrl=String(campaign?.target_url||'').trim();
  const geoTarget=Array.isArray(campaign?.geo_target)?campaign.geo_target:[];
  const geoList=geoTarget.length?`${geoTarget.slice(0,8).map((country)=>esc(String(country||'').toUpperCase())).join(', ')}${geoTarget.length>8?` +${geoTarget.length-8} more`:''}`:'ALL';
  const creativePayload=asObjectRecord(campaign?.creative_payload);
  const fallbackHeadline=String(creativePayload.headline||campaign?.title||'').trim();
  const fallbackDescription=String(creativePayload.description||campaign?.description||'').trim();
  const fallbackBrand=String(creativePayload.brand_name||campaign?.title||'').trim();
  const fallbackSponsor=String(creativePayload.sponsor_label||'Sponsored').trim();
  const fallbackCta=String(creativePayload.cta_label||'Open').trim();
  const previewMarkup=showPreview
   ?renderCustomAdPreviewCard({
     platform:campaign?.platform||'WEB',
     placement:campaign?.placement||customAdSelectionToken(
      normalizeCustomAdFormat(creativePayload.primary_format||creativePayload.ad_format||'DISPLAY'),
      normalizeCustomLayoutKey(creativePayload.layout||'STANDARD'),
      normalizeCustomBuilderMode(creativePayload.builder_mode||'RECOMMENDED')
     ),
     display_preferences:creativePayload,
     headline:fallbackHeadline,
     secondaryTitle:String(creativePayload.secondary_title||'').trim(),
     description:fallbackDescription,
     ctaLabel:fallbackCta,
     brandName:fallbackBrand,
     sponsorLabel:fallbackSponsor,
     targetUrl,
     theme:String(creativePayload.preview_theme||'ocean').trim(),
     imageUrl,
     editable:false,
    })
   :'';
  const targetCell=targetUrl?`<a href="${esc(targetUrl)}" target="_blank" rel="noopener">${esc(targetUrl)}</a>`:'-';
  return `<article class="admin-profile-entity-card">
   <div class="admin-profile-entity-head">
    <div>
     <strong>${esc(campaign.title||'-')}</strong>
     ${campaign.description?`<p class="muted">${esc(campaign.description)}</p>`:''}
    </div>
    ${pill(campaign.status||'DRAFT')}
   </div>
   <div class="admin-profile-mini-grid">
    <div><span>Budget / Spent</span><strong>${esc(`${inr(campaign.budget||0)} / ${inr(campaign.spent||0)}`)}</strong></div>
    <div><span>Bid / CTR</span><strong>${esc(`${inr(campaign.bid_amount||0)} / ${Number.isFinite(Number(campaign.expected_ctr))?`${Number(campaign.expected_ctr).toFixed(2)}%`:'-'}`)}</strong></div>
    <div><span>Platform</span><strong>${esc(`${normalizePlatform(campaign.platform||'WEB')} · ${toCategoryLabel(campaign.category||'GENERAL')}`)}</strong></div>
    <div><span>Device</span><strong>${esc(campaign.device_target||'ALL')}</strong></div>
    <div><span>Countries</span><strong title="${esc(geoTarget.join(', '))}">${geoList}</strong></div>
    <div><span>Schedule</span><strong>${esc(`${campaign.schedule_mode||'ONE_TIME'} · ${campaignDateRange(campaign)}`)}</strong></div>
    <div><span>Ad size</span><strong>${esc(campaign.ad_size||'-')}</strong></div>
    <div><span>Impr / Clicks</span><strong>${esc(`${Number(campaign?._count?.impressions||0).toLocaleString()} / ${Number(campaign?._count?.clicks||0).toLocaleString()}`)}</strong></div>
   </div>
   <div class="admin-profile-creative-row">
    <div class="admin-profile-creative-preview">${showPreview?previewMarkup:'<div class="admin-profile-creative-fallback">Preview moved to history summary</div>'}</div>
    <div class="admin-profile-link-stack">
     <div><span>Model</span><strong>${esc(campaign.billing_model||'CPM')}</strong></div>
     <div><span>Target URL</span>${targetCell}</div>
     <div><span>Creative</span><strong>${esc(fallbackHeadline||fallbackBrand||'Preview ready')}</strong></div>
    </div>
   </div>
  </article>`;
 };
 const campaignRows=liveCampaigns.map((campaign)=>renderCampaignCard(campaign,true)).join('');
 const historyRows=historyCampaigns.map((campaign)=>renderCampaignCard(campaign,false)).join('');
 const headTitle=modal.querySelector('#adminProfileTitle');
 const closeButton=modal.querySelector('[data-action="close-admin-profile"]');
 if(headTitle instanceof HTMLElement)headTitle.textContent=translateUi('user_verification_profile','User Verification Profile');
 if(closeButton instanceof HTMLButtonElement)closeButton.textContent=translateUi('close','Close');
 body.innerHTML=[
  `<section class="admin-profile-overview-card">
    <div class="admin-profile-overview-top">
      <div>
        <p class="admin-profile-kicker">${esc(translateUi('overview','Overview'))}</p>
        <h4>${esc(user.name||'-')}</h4>
        <p class="muted">${esc(user.email||'-')}</p>
      </div>
      <div class="admin-profile-status-stack">${pill(user.is_active?'ACTIVE':'SUSPENDED')}${pill(user.api_key_2fa_enabled?'2FA ENABLED':'2FA DISABLED')}<span class="status-chip">${esc(user.role||'-')}</span></div>
    </div>
    <div class="admin-profile-stat-grid">
      <article class="admin-profile-stat"><span>${esc(translateUi('wallet_balance','Wallet Balance'))}</span><strong>${inr(user.wallet_balance||0)}</strong></article>
      <article class="admin-profile-stat"><span>${esc(translateUi('ad_credit','Ad Credit'))}</span><strong>${inr(user.ad_credit_balance||0)}</strong></article>
      <article class="admin-profile-stat"><span>${esc(translateUi('approved_sites','Approved Sites'))}</span><strong>${esc(Number(summary.websites_approved||0).toLocaleString())}</strong></article>
      <article class="admin-profile-stat"><span>${esc(translateUi('active_campaigns','Active Campaigns'))}</span><strong>${esc(Number(summary.campaigns_active||0).toLocaleString())}</strong></article>
      <article class="admin-profile-stat"><span>Budget</span><strong>${inr(summary.total_budget||0)}</strong></article>
      <article class="admin-profile-stat"><span>Spent</span><strong>${inr(summary.total_spent||0)}</strong></article>
      <article class="admin-profile-stat"><span>Impressions</span><strong>${esc(Number(summary.total_impressions||0).toLocaleString())}</strong></article>
      <article class="admin-profile-stat"><span>Clicks / CTR</span><strong>${esc(`${Number(summary.total_clicks||0).toLocaleString()} / ${Number(summary.weighted_ctr||0).toFixed(2)}%`)}</strong></article>
    </div>
    <div class="check-grid admin-profile-tight-checks">${checkBadge('Websites',Number(summary.websites_total||0)>0)}${checkBadge(translateUi('approved_sites','Approved Sites'),Number(summary.websites_approved||0)>0)}${checkBadge('Campaigns',Number(summary.campaigns_total||0)>0)}${checkBadge(translateUi('active_campaigns','Active Campaigns'),Number(summary.campaigns_active||0)>0)}</div>
    <p class="muted action-note">Created: ${esc(formatDate(user.created_at))} | Updated: ${esc(formatDate(user.updated_at))} | Recovery key: ${esc(user.recovery_key_last4?`•••• ${user.recovery_key_last4}`:'Not issued')}</p>
   </section>`,
  `<div class="admin-profile-content-grid">
    <section class="admin-profile-section admin-profile-section-compact">
      <div class="admin-profile-section-head"><h4>${esc(translateUi('websites_posted','Websites Posted'))} (${websites.length})</h4><p class="muted">Verification footprint, requested volume, and live rule coverage.</p></div>
      ${websites.length?`<div class="admin-profile-entity-list">${websiteCards}</div>`:'<p class="empty">No websites found.</p>'}
    </section>
    <section class="admin-profile-section admin-profile-section-compact">
      <div class="admin-profile-section-head"><h4>${esc(translateUi('live_pending_campaigns','Live/Pending Campaigns'))} (${liveCampaigns.length})</h4><p class="muted">Compact review of delivery scope, budget, creative, and destination links.</p></div>
      ${liveCampaigns.length?`<div class="admin-profile-entity-list">${campaignRows}</div>`:'<p class="empty">No active or pending campaigns found.</p>'}
    </section>
    <section class="admin-profile-section admin-profile-section-compact">
      <div class="admin-profile-section-head"><h4>${esc(translateUi('campaign_history','Campaign History'))} (${historyCampaigns.length})</h4><p class="muted">Completed and rejected campaigns stay separated so active operations remain easy to read.</p></div>
      ${historyCampaigns.length?`<div class="admin-profile-entity-list admin-profile-history-list">${historyRows}</div>`:'<p class="empty">No completed or rejected campaigns found.</p>'}
    </section>
   </div>`,
 ].join('');
 modal.classList.remove('hidden');
}

async function openAdminUserProfileModal(userId){
 const normalizedId=String(userId||'').trim();
 if(!normalizedId){toast('User id not available for this row.');return;}
 const modal=ensureAdminUserProfileModal();
 const body=modal.querySelector('#adminUserProfileBody');
 ADMIN_USER_PROFILE_CACHE=null;
 if(body instanceof HTMLElement)body.innerHTML=DOMPurify.sanitize('<p class="muted">Loading user verification profile...</p>');
 modal.classList.remove('hidden');
 try{
  const payload=extractData(await request(`/api/admin/users/${encodeURIComponent(normalizedId)}/profile`));
  renderAdminUserProfileModal(payload);
 }catch(err){
  if(body instanceof HTMLElement)body.innerHTML=DOMPurify.sanitize(`<p class="empty">${esc(errMsg(err))}</p>`);
 }
}

function renderAdminPublishers(items){
 const body=document.getElementById('adminPendingPublishersBody');
 if(!body)return;
 if(!Array.isArray(items)||!items.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="6" class="empty">No pending publishers.</td></tr>');annotateResponsiveTables();return;}
 body.innerHTML=items.map((item)=>{
  const publisherId=esc(item.id||'');
  const userId=esc(item.user?.id||item.user_id||'');
  const domain=esc(item.domain||item.website_url||'-');
  const email=esc(item.user?.email||'-');
  const name=esc(item.user?.name||'-');
  const requestedDailyAds=Math.max(0,Number(item?.requested_daily_ads||0));
  const adUnitCount=Math.max(0,Number(item?._count?.ad_units||0));
  const created=formatDate(item.created_at);
  return `<tr>
   <td>${name}</td>
   <td>${email}</td>
   <td>${domain}<div class="subtle">Requested: ${requestedDailyAds>0?requestedDailyAds.toLocaleString():'0'} / day | Rules: ${adUnitCount}</div></td>
   <td>${created}</td>
   <td>${pill(item.status||'PENDING')}</td>
   <td>
   <div class="action-row">
    <button class="btn btn-light" type="button" data-action="view-user-profile" data-user-id="${userId}">View Profile</button>
    <button class="btn btn-dark" type="button" data-action="approve-publisher" data-id="${publisherId}">Approve</button>
    <button class="btn btn-light" type="button" data-action="reject-publisher" data-id="${publisherId}">Reject</button>
    </div>
   </td>
  </tr>`;
 }).join('');
 annotateResponsiveTables();
}

function renderAdminCampaigns(items){
 const body=document.getElementById('adminPendingCampaignsBody');
 if(!body)return;
 if(!Array.isArray(items)||!items.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="9" class="empty">No campaigns found.</td></tr>');annotateResponsiveTables();return;}
 body.innerHTML=items.map((item)=>{
   const campaignId=esc(item.id||'');
   const userId=esc(item.advertiser?.id||item.advertiser_id||'');
   const title=esc(item.title||'-');
   const owner=esc(item.advertiser?.email||'-');
   const status=String(item.status||'').toUpperCase();
   const budget=inr(item.budget||0);
   const spent=inr(item.spent||0);
   const bid=inr(item.bid_amount||0);
   const created=formatDate(item.created_at);
   const impressions=Math.max(0,Number(item?._count?.impressions||0));
   const clicks=Math.max(0,Number(item?._count?.clicks||0));
   const approveBtn=status==='PENDING'?`<button class="btn btn-dark" type="button" data-action="approve-campaign" data-id="${campaignId}">Approve</button>`:'';
   const rejectBtn=status==='PENDING'?`<button class="btn btn-light" type="button" data-action="reject-campaign" data-id="${campaignId}">Reject</button>`:'';
   const settleBtn=(status==='ACTIVE'||status==='PAUSED'||status==='PENDING')?`<button class="btn btn-light" type="button" data-action="settle-campaign" data-id="${campaignId}">Stop & Settle</button>`:'';
   return `<tr>
    <td>${title}</td>
    <td>${owner}<div class="subtle">Impr: ${impressions.toLocaleString()} | Clicks: ${clicks.toLocaleString()}</div></td>
    <td>${esc(item.platform||'-')}</td>
    <td>${budget}</td>
    <td>${spent}</td>
    <td>${bid}</td>
    <td>${pill(status||'DRAFT')}</td>
    <td>${created}</td>
    <td>
     <div class="action-row">
      <button class="btn btn-light" type="button" data-action="view-user-profile" data-user-id="${userId}">View Profile</button>
      ${approveBtn}${rejectBtn}${settleBtn}
     </div>
    </td>
   </tr>`;
 }).join('');
 annotateResponsiveTables();
}

function renderAdminUsers(items,currentAdminId){
 const body=document.getElementById('adminUsersBody');
 if(!body)return;
 if(!Array.isArray(items)||!items.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="6" class="empty">No users found.</td></tr>');annotateResponsiveTables();return;}
 body.innerHTML=items.map((item)=>{
  const userId=esc(item.id||'');
  const isCurrent=String(item.id||'')===String(currentAdminId||'');
  const isActive=Boolean(item.is_active);
  const actionBtn=isCurrent?'<span class="subtle">Current session</span>':isActive?`<button class="btn btn-light" type="button" data-action="suspend-user" data-id="${userId}">Suspend</button>`:`<button class="btn btn-dark" type="button" data-action="activate-user" data-id="${userId}">Activate</button>`;
  const profileBtn=`<button class="btn btn-light" type="button" data-action="view-user-profile" data-user-id="${userId}">View Profile</button>`;
  return `<tr><td>${esc(item.name||'-')}</td><td>${esc(item.email||'-')}</td><td>${esc(item.role||'-')}</td><td>${pill(isActive?'ACTIVE':'SUSPENDED')}</td><td>${esc(formatDate(item.created_at))}</td><td><div class="action-row">${profileBtn}${actionBtn}</div></td></tr>`;
 }).join('');
 annotateResponsiveTables();
}

const ADMIN_SUPPORT_TICKET_STATUSES=['OPEN','IN_REVIEW','RESOLVED','CLOSED'];
const ADMIN_SUPPORT_TICKET_PRIORITIES=['LOW','MEDIUM','HIGH','URGENT'];

function supportTicketStatusOptions(selected){
 return ADMIN_SUPPORT_TICKET_STATUSES.map((status)=>`<option value="${status}"${String(selected||'').toUpperCase()===status?' selected':''}>${status.replace(/_/g,' ')}</option>`).join('');
}

function supportTicketPriorityOptions(selected){
 return ADMIN_SUPPORT_TICKET_PRIORITIES.map((priority)=>`<option value="${priority}"${String(selected||'').toUpperCase()===priority?' selected':''}>${priority}</option>`).join('');
}

function renderAdminSupportTickets(items){
 const body=document.getElementById('adminSupportTicketsBody');
 if(!body)return;
 if(!Array.isArray(items)||!items.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="7" class="empty">No support tickets found.</td></tr>');annotateResponsiveTables();return;}
 body.innerHTML=items.map((item)=>{
  const id=esc(item.id||'');
  const subject=esc(item.subject||'Untitled ticket');
  const category=esc(String(item.category||'GENERAL').replace(/_/g,' '));
  const status=String(item.status||'OPEN').toUpperCase();
  const priority=String(item.priority||'MEDIUM').toUpperCase();
  const slaLabels={overdue:'Overdue',due_soon:'Due soon',on_track:'On track',resolved_late:'Resolved late',resolved_on_time:'Resolved on time',unknown:'SLA unknown'};
  const slaLabel=esc(slaLabels[item.sla?.state]||'SLA unknown');
  const slaDue=item.sla?.due_at?esc(formatDate(item.sla.due_at)):'';
  const created=formatDate(item.created_at);
  const updated=formatDate(item.updated_at);
  const reviewedBy=String(item.reviewed_by?.name||item.reviewed_by?.email||'').trim();
  const attachmentUrl=String(item.attachment_url||'').trim();
  const attachmentName=esc(item.attachment_name||'Attachment');
  const attachmentCell=attachmentUrl?`<a href="${esc(attachmentUrl)}" target="_blank" rel="noopener">${attachmentName}</a><div class="subtle">${esc(String(item.attachment_kind||'FILE'))} | ${esc(formatFileSize(item.attachment_size))}</div>`:'<span class="subtle">No file</span>';
  const userId=String(item.user?.id||'').trim();
  const viewProfileBtn=userId?`<button class="btn btn-light" type="button" data-action="view-user-profile" data-user-id="${esc(userId)}">View Profile</button>`:'';
  return `<tr><td><input type="checkbox" data-ticket-select data-id="${id}" aria-label="Select ticket ${id}"></td><td><strong>${subject}</strong><div class="subtle">${category} | ${esc(created)}</div><div class="subtle">${esc(String(item.message||'').trim().slice(0,180)||'-')}</div></td><td>${esc(item.user?.name||'-')}<div class="subtle">${esc(item.user?.email||'-')}</div><div class="subtle">${esc(item.user?.role||'-')}</div></td><td>${pill(status)}<div class="subtle">${priority}</div><div class="subtle">${slaLabel}${slaDue?` · ${slaDue}`:''}</div></td><td>${attachmentCell}</td><td>${esc(updated)}${reviewedBy?`<div class="subtle">By ${esc(reviewedBy)}</div>`:''}</td><td><div class="action-column ticket-admin-actions"><select data-ticket-status data-id="${id}">${supportTicketStatusOptions(status)}</select><select data-ticket-priority data-id="${id}">${supportTicketPriorityOptions(priority)}</select><input type="text" data-ticket-note data-id="${id}" maxlength="2000" placeholder="Admin note" value="${esc(item.admin_note||'')}"><div class="action-row">${viewProfileBtn}<button class="btn btn-dark" type="button" data-action="save-support-ticket" data-id="${id}" data-updated-at="${esc(item.updated_at||'')}">Save</button><button class="btn btn-light danger-outline" type="button" data-action="delete-support-ticket" data-id="${id}">Delete</button></div></div></td></tr>`;
 }).join('');
 annotateResponsiveTables();
}

function renderAdminWebsites(items){
 const body=document.getElementById('adminWebsitesBody');
 if(!body)return;
 if(!Array.isArray(items)||!items.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="8" class="empty">No websites found.</td></tr>');annotateResponsiveTables();return;}
 body.innerHTML=items.map((item)=>{
  const websiteId=esc(item.id||'');
  const status=String(item.status||'').toUpperCase();
  const ownerEmail=esc(item.user?.email||'-');
  const ownerName=esc(item.user?.name||'-');
  const ownerUserId=String(item.user?.id||'').trim();
  const adUnits=Array.isArray(item?.ad_units)?item.ad_units:[];
  const activeRules=adUnits.filter((rule)=>Boolean(rule?.is_active)).length;
  const adUnitsCount=Number(item._count?.ad_units||adUnits.length||0);
  const requestedDailyAds=Math.max(0,Number(item?.requested_daily_ads||0));
  const deliveryPlanSummary=requestedDailyAds>WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT?'Unlimited ads/day requested':requestedDailyAds>0?`${requestedDailyAds.toLocaleString()} ads/day requested`:'Not submitted';
  const deliveryRuleSummary=adUnitsCount>0?`${activeRules}/${adUnitsCount} active rules`:'No rules configured';
  const volumeSummary=requestedDailyAds>WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT?(status==='APPROVED'?'Unlimited volume approved by admin.':'Unlimited volume request pending admin review.'):''; 
  const verificationSummary=[
   checkBadge('Domain',Boolean(item?.domain_verified)),
   checkBadge('Sitemap',Boolean(item?.sitemap_url)),
   checkBadge('Policies',Boolean(item?.sitemap_policy_verified)),
   checkBadge('Install',Boolean(item?.integration_snippet_verified)),
  ].join('');
  const lifecycleNote=String(item?.auto_verification_note||'').trim();
  const approveBtn=status==='PENDING'?`<button class="btn btn-dark" type="button" data-action="approve-website" data-id="${websiteId}">Approve</button>`:'';
  const reactivateBtn=(status==='REJECTED'||status==='BANNED')?`<button class="btn btn-dark" type="button" data-action="reactivate-website" data-id="${websiteId}">Reactivate</button>`:'';
  const rejectBtn=status==='PENDING'?`<button class="btn btn-light" type="button" data-action="reject-website" data-id="${websiteId}">Reject</button>`:'';
  const suspendBtn=status==='APPROVED'?`<button class="btn btn-light" type="button" data-action="suspend-website" data-id="${websiteId}">Suspend</button>`:'';
  const rescanBtn=`<button class="btn btn-light" type="button" data-action="rescan-website" data-id="${websiteId}">Re-scan</button>`;
  const viewProfileBtn=ownerUserId?`<button class="btn btn-light" type="button" data-action="view-user-profile" data-user-id="${esc(ownerUserId)}">View Profile</button>`:'';
  return `<tr><td>${esc(item.domain||item.website_url||'-')}<div class="subtle">URL: ${esc(item.website_url||'-')}</div></td><td>${ownerEmail}<div class="subtle">${ownerName}</div></td><td><div class="check-grid">${verificationSummary}</div><div class="subtle">Method: ${esc(item?.verification_method||'-')}</div></td><td><div class="subtle">${esc(deliveryPlanSummary)}</div><div class="subtle">${esc(deliveryRuleSummary)}</div>${volumeSummary?`<div class="subtle">${esc(volumeSummary)}</div>`:''}</td><td>${pill(status||'PENDING')}${lifecycleNote?`<div class="subtle">${esc(lifecycleNote)}</div>`:''}</td><td>${esc(formatDate(item?.final_verification_checked_at||item?.verified_at||item?.updated_at||item?.created_at))}</td><td>${esc(formatDate(item.created_at))}</td><td><div class="action-row">${viewProfileBtn}${approveBtn}${reactivateBtn}${rejectBtn}${suspendBtn}${rescanBtn}</div></td></tr>`;
 }).join('');
 annotateResponsiveTables();
}

function renderAdminAdUnits(items){
 const body=document.getElementById('adminAdUnitsBody');
 if(!body)return;
 if(!Array.isArray(items)||!items.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="7" class="empty">No delivery rules found.</td></tr>');annotateResponsiveTables();return;}
 body.innerHTML=items.map((item)=>{
  const adUnitId=esc(item.id||'');
  const isActive=Boolean(item.is_active);
  const actionBtn=isActive?`<button class="btn btn-light" type="button" data-action="deactivate-ad-unit" data-id="${adUnitId}">Suspend Delivery</button>`:`<button class="btn btn-dark" type="button" data-action="activate-ad-unit" data-id="${adUnitId}">Activate Delivery</button>`;
  const matchedCampaigns=Math.max(0,Number(item.matched_campaigns||0));
  const websiteLabel=item.publisher?.domain||item.publisher?.website_url||'-';
  const placementLabel=String(item.placement||'Default slot').trim()||'Default slot';
  return `<tr><td>${esc(formatDeliveryRuleName(item,websiteLabel))}<div class="subtle">Placement: ${esc(placementLabel)} | Size: ${esc(item.size||'-')}</div></td><td>${esc(websiteLabel)}<div class="subtle">${esc(item.publisher?.user?.email||'-')}</div></td><td>${esc(item.platform||'-')}</td><td>${pill(isActive?'ACTIVE':'INACTIVE')}</td><td>${esc(matchedCampaigns.toLocaleString())}</td><td>${esc(Number(item._count?.impressions||0).toLocaleString())}</td><td><div class="action-row">${actionBtn}</div></td></tr>`;
 }).join('');
 annotateResponsiveTables();
}

function renderAdminAccountDeletionRequests(items){
 const body=document.getElementById('adminAccountDeletionBody');
 if(!body)return;
 if(!Array.isArray(items)||!items.length){body.innerHTML=DOMPurify.sanitize('<tr><td colspan="7" class="empty">No account deletion requests found.</td></tr>');annotateResponsiveTables();return;}
 body.innerHTML=items.map((item)=>{
  const requestId=esc(item.id||'');
  const userId=String(item.user?.id||'').trim();
  const status=String(item.status||'PENDING').toUpperCase();
  const payoutMethod=item.payout_method?String(item.payout_method.type||'').toUpperCase()==='UPI'?`UPI: ${item.payout_method.upi_id||'-'}`:`Bank${item.payout_method.cashfree_beneficiary_id?' linked':' pending link'}`:'No payout method';
  const note=String(item.admin_note||'').trim();
  const approveBtn=status==='PENDING'?`<button class="btn btn-dark" type="button" data-action="approve-account-deletion" data-id="${requestId}">Approve</button>`:'';
  const rejectBtn=status==='PENDING'?`<button class="btn btn-light" type="button" data-action="reject-account-deletion" data-id="${requestId}">Reject</button>`:'';
  const viewProfileBtn=userId?`<button class="btn btn-light" type="button" data-action="view-user-profile" data-user-id="${esc(userId)}">View Profile</button>`:'';
  return `<tr><td>${esc(item.user?.name||'-')}<div class="subtle">${esc(item.user?.email||'-')}</div><div class="subtle">ID: ${esc(item.user?.id||'-')}</div></td><td>${esc(item.user?.role||'-')}</td><td>${inr(Number(item.refund_amount||item.wallet_balance_snapshot||0))}<div class="subtle">Ad credit snapshot: ${inr(Number(item.ad_credit_balance_snapshot||0))}</div></td><td>${esc(payoutMethod)}<div class="subtle">${item.payout_method?.cashfree_beneficiary_id?`Beneficiary ${esc(item.payout_method.cashfree_beneficiary_id)}`:'Cashfree beneficiary not ready'}</div></td><td>${pill(status)}${note?`<div class="subtle">${esc(note)}</div>`:''}</td><td>${esc(formatDate(item.requested_at||item.created_at))}</td><td><div class="action-row">${viewProfileBtn}${approveBtn}${rejectBtn}</div></td></tr>`;
 }).join('');
 annotateResponsiveTables();
}

function bindMaintenancePanel(){
 const panel=document.getElementById('maintenanceJobs');
 const status=document.getElementById('maintenanceStatus');
 if(!panel||!status)return;
 const names={pending_deposits:'Pending deposits',elapsed_campaigns:'Elapsed campaigns',upload_assets:'Upload cleanup'};
 const load=async()=>{
  try{
   const jobs=extractData(await request('/api/admin/maintenance'));
   panel.replaceChildren();
   for(const [key,label] of Object.entries(names)){
    const job=jobs?.[key];if(!job)continue;
    const card=document.createElement('article');card.className='insight-card';
    const title=document.createElement('strong');title.textContent=label;
    const detail=document.createElement('p');detail.textContent=`${job.running?'Running':job.last_outcome} · ${job.coordination} · Last success: ${job.last_success_at||'Never'} · Failures: ${job.consecutive_failures} · Lease skips: ${job.lease_skips}`;
    const button=document.createElement('button');button.type='button';button.className='btn btn-light';button.textContent='Run job';button.disabled=job.running;
    button.addEventListener('click',async()=>{
     if(!window.confirm(`Request ${label} maintenance now?`))return;
     button.disabled=true;
     try{await request(`/api/admin/maintenance/${encodeURIComponent(key)}/run`,{method:'POST'});status.textContent='Run requested. Refresh to see the latest result.';await load();}
     catch(error){status.textContent=errMsg(error);button.disabled=false;}
    });
    card.append(title,detail,button);panel.append(card);
   }
   status.textContent='Status reflects this API instance. Refresh to view the latest result.';
  }catch(error){status.textContent=errMsg(error);}
 };
 document.getElementById('maintenanceRefresh')?.addEventListener('click',load);
 void load();
}

function bindAdminDashboard(){
 bindMaintenancePanel();
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminRefreshBtn');
 const calibrateBtn=document.getElementById('adminOptimizerCalibrateBtn');
 const warmStartBtn=document.getElementById('adminOptimizerWarmStartBtn');
 const statusText=document.getElementById('adminLastUpdated');
 const optimizerStatusText=document.getElementById('adminOptimizerStatus');
 const setText=(id,value)=>{
  const node=document.getElementById(id);
  if(node)node.textContent=String(value??'');
 };
 const formatPct=(value,digits=2)=>{
  const n=Number(value||0);
  return Number.isFinite(n)?`${(n*100).toFixed(digits)}%`:`${(0).toFixed(digits)}%`;
 };
 const formatCompact=(value)=>{
  const n=Number(value||0);
  return Number.isFinite(n)?Math.round(n).toLocaleString():'0';
 };
 const setBusy=(busy)=>{
  if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=busy;
  if(calibrateBtn instanceof HTMLButtonElement&&busy)calibrateBtn.disabled=true;
  if(warmStartBtn instanceof HTMLButtonElement&&busy)warmStartBtn.disabled=true;
  if(statusText instanceof HTMLElement)statusText.textContent=busy?'Refreshing admin data...':`Last sync: ${new Date().toLocaleTimeString()}`;
 };

 const load=async(silent=false)=>{
  setBusy(true);
  try{
   const [statsRaw,usersRaw,publishersRaw,campaignsRaw,websitesRaw,adUnitsRaw,optimizerRaw,supportTicketsRaw]=await Promise.all([
     request('/api/admin/stats'),
     request('/api/admin/users?page=1&limit=12'),
     request('/api/admin/publishers?page=1&limit=1'),
     request('/api/admin/campaigns?page=1&limit=1'),
     request('/api/admin/websites?page=1&limit=1'),
     request('/api/admin/ad-units?page=1&limit=1'),
     request('/api/admin/optimizer/health'),
     request('/api/admin/support-tickets?page=1&limit=1')
    ]);
   const stats=extractData(statsRaw)||{};
   const usersData=extractData(usersRaw)||{};
   const publishersData=extractData(publishersRaw)||{};
   const campaignsData=extractData(campaignsRaw)||{};
   const websitesData=extractData(websitesRaw)||{};
   const adUnitsData=extractData(adUnitsRaw)||{};
   const optimizerData=extractData(optimizerRaw)||{};
   const supportTicketsData=extractData(supportTicketsRaw)||{};
   const model=optimizerData.realtime_model||{};
   const recent=optimizerData.recent_window||{};
   const calibration=model.calibration||{};
   const shadow=optimizerData.shadow_ranking||{};
   const latestSnapshot=optimizerData.latest_snapshot||null;
   if(document.getElementById('adminUsers'))document.getElementById('adminUsers').textContent=String(stats.users??0);
   if(document.getElementById('adminPublishers'))document.getElementById('adminPublishers').textContent=String(stats.publishers?.total??0);
   if(document.getElementById('adminCampaigns'))document.getElementById('adminCampaigns').textContent=String(stats.campaigns?.total??0);
   if(document.getElementById('adminRevenue'))document.getElementById('adminRevenue').textContent=inr(stats.total_revenue||0);
   if(document.getElementById('adminCtr'))document.getElementById('adminCtr').textContent=String(stats.ctr||'0.00%');
   if(document.getElementById('adminBannedIps'))document.getElementById('adminBannedIps').textContent=String(stats.banned_ips??0);
   if(document.getElementById('adminUsersCount'))document.getElementById('adminUsersCount').textContent=String(usersData.total??0);
   if(document.getElementById('adminPublisherQueueCount'))document.getElementById('adminPublisherQueueCount').textContent=String(publishersData.total??0);
   if(document.getElementById('adminCampaignQueueCount'))document.getElementById('adminCampaignQueueCount').textContent=String(campaignsData.total??0);
   if(document.getElementById('adminWebsitesCount'))document.getElementById('adminWebsitesCount').textContent=String(websitesData.total??0);
   if(document.getElementById('adminAdUnitsCount'))document.getElementById('adminAdUnitsCount').textContent=String(adUnitsData.total??0);
   if(document.getElementById('adminSupportTicketsCount'))document.getElementById('adminSupportTicketsCount').textContent=String(supportTicketsData.total??0);
   setText('adminOptimizerEvents',formatCompact(model.events||0));
   setText('adminOptimizerEventsMeta',`Positives ${formatCompact(model.positives||0)} | Updated ${formatDate(model.updated_at)}`);
   setText('adminOptimizerCtrModel',formatPct(model.empirical_ctr||0,2));
   setText('adminOptimizerCtrMeta',`Observed ${formatPct(recent.observed_ctr_last_window||0,2)} | Predicted ${formatPct(recent.avg_predicted_ctr_last_window||0,2)}`);
   setText('adminOptimizerCalibration',`${Number(calibration.multiplier||1).toFixed(3)}x`);
   setText('adminOptimizerCalibrationMeta',`Bias ${Number(calibration.bias_offset||0).toFixed(3)} | Blend ${Number(calibration.empirical_blend_bonus||0).toFixed(3)}`);
   setText('adminOptimizerShadow',formatPct(recent.shadow_divergence_rate||0,2));
   setText('adminOptimizerShadowMeta',shadow.enabled?`Shadow on | ${formatCompact(recent.shadow_diverged_last_window||0)} diverged winners`:'Shadow ranking disabled');
   setText('adminOptimizerDecisions',formatCompact(recent.decisions_last_window||0));
   setText('adminOptimizerDecisionsMeta',`Last hour ${formatCompact(recent.decisions_last_hour||0)} | Window ${recent.lookback_hours||24}h`);
   setText('adminOptimizerWeights',formatCompact(model.weight_counts?.total||0));
   setText('adminOptimizerWeightsMeta',`Campaign ${formatCompact(model.weight_counts?.campaign||0)} | Interest ${formatCompact(model.weight_counts?.interest||0)}`);
   if(optimizerStatusText instanceof HTMLElement){
    const snapshotText=latestSnapshot&&latestSnapshot.created_at?`Last snapshot ${formatDate(latestSnapshot.created_at)}`:'No snapshot yet';
    optimizerStatusText.textContent=`${snapshotText} | Calibration source ${String(calibration.source||'-')} | Sample ${formatCompact(calibration.sample_size||0)} impressions`;
   }
  }catch(err){
   if(!silent)toast(errMsg(err),'error');
   if(optimizerStatusText instanceof HTMLElement)optimizerStatusText.textContent='Optimizer diagnostics are unavailable right now.';
  }finally{
   setBusy(false);
   if(calibrateBtn instanceof HTMLButtonElement)calibrateBtn.disabled=false;
   if(warmStartBtn instanceof HTMLButtonElement)warmStartBtn.disabled=false;
  }
 };

 refreshBtn?.addEventListener('click',()=>{load().catch(()=>{});});
 calibrateBtn?.addEventListener('click',async()=>{
  if(!(calibrateBtn instanceof HTMLButtonElement))return;
  calibrateBtn.disabled=true;
  if(optimizerStatusText instanceof HTMLElement)optimizerStatusText.textContent='Running optimizer calibration...';
  try{
   const result=extractData(await request('/api/admin/optimizer/calibrate',{method:'POST'}))||{};
   toast(`Optimizer calibration completed. Sample ${Number(result.impression_sample_size||0).toLocaleString()} impressions.`);
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
   if(optimizerStatusText instanceof HTMLElement)optimizerStatusText.textContent='Optimizer calibration failed.';
 }finally{
  calibrateBtn.disabled=false;
 }
 });
 warmStartBtn?.addEventListener('click',async()=>{
  if(!(warmStartBtn instanceof HTMLButtonElement))return;
  warmStartBtn.disabled=true;
  if(optimizerStatusText instanceof HTMLElement)optimizerStatusText.textContent='Seeding warm-start optimizer data...';
  try{
   const result=extractData(await request('/api/admin/optimizer/warm-start',{method:'POST'}))||{};
   const created=Number(result.created_feedback_events||0).toLocaleString();
   toast(result.seeded===false?'Warm-start skipped because live optimizer data already exists.':`Optimizer warm-start completed. Seeded ${created} feedback events.`);
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
   if(optimizerStatusText instanceof HTMLElement)optimizerStatusText.textContent='Optimizer warm-start failed.';
  }finally{
   warmStartBtn.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function adminFilterTerm(input){
 return String(input instanceof HTMLInputElement?input.value:'').trim().toLowerCase();
}

function adminSelectValue(input,defaultValue='ALL'){
 return String(input instanceof HTMLSelectElement?input.value:defaultValue).trim().toUpperCase()||defaultValue;
}

function textMatch(value,term){
 if(!term)return true;
 return String(value||'').toLowerCase().includes(term);
}

function bindAdminUsersPage(){
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminUsersRefreshBtn');
 const searchInput=document.getElementById('adminUsersSearch');
 const searchBtn=document.getElementById('adminUsersSearchBtn');
 const roleFilter=document.getElementById('adminUsersRoleFilter');
 const statusFilter=document.getElementById('adminUsersStatusFilter');
 const body=document.getElementById('adminUsersBody');
 const statusText=document.getElementById('adminUsersLastUpdated');
 let allItems=[];
 const setBusy=(busy)=>{
  if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=busy;
  if(searchBtn instanceof HTMLButtonElement)searchBtn.disabled=busy;
  if(statusText instanceof HTMLElement)statusText.textContent=busy?'Refreshing users...':`Last sync: ${new Date().toLocaleTimeString()}`;
 };
 const applyFilter=()=>{
  const term=adminFilterTerm(searchInput);
  const roleValue=adminSelectValue(roleFilter);
  const statusValue=adminSelectValue(statusFilter);
  const filtered=allItems.filter((item)=>{
   const matchesRole=roleValue==='ALL'||String(item?.role||'').toUpperCase()===roleValue;
   const matchesStatus=statusValue==='ALL'||(statusValue==='ACTIVE'&&Boolean(item?.is_active))||(statusValue==='SUSPENDED'&&!Boolean(item?.is_active));
   if(!matchesRole||!matchesStatus)return false;
   if(!term)return true;
   return textMatch(item?.name,term)||textMatch(item?.email,term)||textMatch(item?.role,term);
  });
  renderAdminUsers(filtered,state.user?.id);
 };
 const load=async(silent=false)=>{
  setBusy(true);
  try{
   const query=searchInput instanceof HTMLInputElement&&searchInput.value.trim()?`&search=${encodeURIComponent(searchInput.value.trim())}`:'';
   const data=extractData(await request(`/api/admin/users?page=1&limit=100${query}`))||{};
   allItems=Array.isArray(data.users)?data.users:[];
   applyFilter();
  }catch(err){
   if(!silent)toast(errMsg(err),'error');
   if(body)body.innerHTML=DOMPurify.sanitize('<tr><td colspan="6" class="empty">Unable to load users.</td></tr>');
  }finally{
   setBusy(false);
  }
 };
 searchInput?.addEventListener('input',applyFilter);
 roleFilter?.addEventListener('change',applyFilter);
 statusFilter?.addEventListener('change',applyFilter);
 searchInput?.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();load(false).catch(()=>{});}});
 searchBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 refreshBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 body?.addEventListener('click',async(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  const profileButton=target.closest('button[data-action="view-user-profile"][data-user-id]');
  if(profileButton instanceof HTMLButtonElement){
   await openAdminUserProfileModal(profileButton.dataset.userId);
   return;
  }
  const button=target.closest('button[data-action][data-id]');
  if(!(button instanceof HTMLButtonElement))return;
  const action=String(button.dataset.action||'');
  const id=String(button.dataset.id||'').trim();
  if(!id)return;
  button.disabled=true;
  try{
   if(action==='suspend-user')await request(`/api/admin/users/${encodeURIComponent(id)}/suspend`,{method:'PATCH'});
   if(action==='activate-user')await request(`/api/admin/users/${encodeURIComponent(id)}/activate`,{method:'PATCH'});
   if(action==='delete-user'){
    toast('Admin delete option is disabled for safety. Use suspend or account-deletion workflow instead.','error');
    return;
   }
   toast('User status updated.');
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }finally{
   button.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function bindAdminPublishersPage(){
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminPublishersRefreshBtn');
 const searchInput=document.getElementById('adminPublishersSearch');
 const searchBtn=document.getElementById('adminPublishersSearchBtn');
 const readinessFilter=document.getElementById('adminPublishersReadinessFilter');
 const body=document.getElementById('adminPendingPublishersBody');
 const statusText=document.getElementById('adminPublishersLastUpdated');
 let allItems=[];
 const setBusy=(busy)=>{
  if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=busy;
  if(searchBtn instanceof HTMLButtonElement)searchBtn.disabled=busy;
  if(statusText instanceof HTMLElement)statusText.textContent=busy?'Refreshing publisher queue...':`Last sync: ${new Date().toLocaleTimeString()}`;
 };
 const applyFilter=()=>{
  const term=adminFilterTerm(searchInput);
  const readinessValue=adminSelectValue(readinessFilter);
  const filtered=allItems.filter((item)=>{
   const requestedDailyAds=Math.max(0,Number(item?.requested_daily_ads||0));
   const adUnitCount=Math.max(0,Number(item?._count?.ad_units||0));
   const matchesReadiness=
    readinessValue==='ALL'||
    (readinessValue==='NORMAL'&&requestedDailyAds>0&&requestedDailyAds<=WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT)||
    (readinessValue==='UNLIMITED'&&requestedDailyAds>WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT)||
    (readinessValue==='SINGLE_RULE'&&adUnitCount<=1)||
    (readinessValue==='MULTI_RULE'&&adUnitCount>1);
   if(!matchesReadiness)return false;
   if(!term)return true;
   return textMatch(item?.domain,term)||textMatch(item?.website_url,term)||textMatch(item?.user?.email,term)||textMatch(item?.user?.name,term)||textMatch(item?.status,term);
  });
  renderAdminPublishers(filtered);
 };
 const load=async(silent=false)=>{
  setBusy(true);
  try{
   const query=searchInput instanceof HTMLInputElement&&searchInput.value.trim()?`&search=${encodeURIComponent(searchInput.value.trim())}`:'';
   const data=extractData(await request(`/api/admin/publishers?page=1&limit=100${query}`))||{};
   allItems=Array.isArray(data.publishers)?data.publishers:[];
   applyFilter();
  }catch(err){
   if(!silent)toast(errMsg(err),'error');
   if(body)body.innerHTML=DOMPurify.sanitize('<tr><td colspan="6" class="empty">Unable to load pending publishers.</td></tr>');
  }finally{
   setBusy(false);
  }
 };
 searchInput?.addEventListener('input',applyFilter);
 readinessFilter?.addEventListener('change',applyFilter);
 searchInput?.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();load(false).catch(()=>{});}});
 searchBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 refreshBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 body?.addEventListener('click',async(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  const profileButton=target.closest('button[data-action="view-user-profile"][data-user-id]');
  if(profileButton instanceof HTMLButtonElement){
   await openAdminUserProfileModal(profileButton.dataset.userId);
   return;
  }
  const button=target.closest('button[data-action][data-id]');
  if(!(button instanceof HTMLButtonElement))return;
  const action=String(button.dataset.action||'');
  const id=String(button.dataset.id||'').trim();
  if(!id)return;
  button.disabled=true;
  try{
   if(action==='approve-publisher')await request(`/api/admin/publishers/${encodeURIComponent(id)}/approve`,{method:'PATCH'});
   if(action==='reject-publisher')await request(`/api/admin/publishers/${encodeURIComponent(id)}/reject`,{method:'PATCH'});
   if(action==='delete-website'){
    toast('Admin delete option is disabled for safety. Use reject, suspend, or re-scan instead.','error');
    return;
   }
   toast('Publisher status updated.');
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }finally{
   button.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function bindAdminCampaignsPage(){
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminCampaignsRefreshBtn');
 const searchInput=document.getElementById('adminCampaignsSearch');
 const searchBtn=document.getElementById('adminCampaignsSearchBtn');
 const statusFilter=document.getElementById('adminCampaignsStatusFilter');
 const platformFilter=document.getElementById('adminCampaignsPlatformFilter');
 const body=document.getElementById('adminPendingCampaignsBody');
 const statusText=document.getElementById('adminCampaignsLastUpdated');
 let allItems=[];
 const setBusy=(busy)=>{
  if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=busy;
  if(searchBtn instanceof HTMLButtonElement)searchBtn.disabled=busy;
  if(statusText instanceof HTMLElement)statusText.textContent=busy?'Refreshing campaigns...':`Last sync: ${new Date().toLocaleTimeString()}`;
 };
 const applyFilter=()=>{
  const term=adminFilterTerm(searchInput);
  const statusValue=adminSelectValue(statusFilter);
  const platformValue=adminSelectValue(platformFilter);
  const filtered=allItems.filter((item)=>{
   const matchesStatus=statusValue==='ALL'||String(item?.status||'').toUpperCase()===statusValue;
   const matchesPlatform=platformValue==='ALL'||String(item?.platform||'').toUpperCase()===platformValue;
   if(!matchesStatus||!matchesPlatform)return false;
   if(!term)return true;
   return textMatch(item?.title,term)||textMatch(item?.description,term)||textMatch(item?.advertiser?.email,term)||textMatch(item?.advertiser?.name,term)||textMatch(item?.status,term)||textMatch(item?.platform,term);
  });
  renderAdminCampaigns(filtered);
 };
 const load=async(silent=false)=>{
  setBusy(true);
  try{
   const query=searchInput instanceof HTMLInputElement&&searchInput.value.trim()?`&search=${encodeURIComponent(searchInput.value.trim())}`:'';
   const data=extractData(await request(`/api/admin/campaigns?page=1&limit=100${query}`))||{};
   allItems=Array.isArray(data.campaigns)?data.campaigns:[];
   applyFilter();
  }catch(err){
   if(!silent)toast(errMsg(err),'error');
   if(body)body.innerHTML=DOMPurify.sanitize('<tr><td colspan="9" class="empty">Unable to load campaigns.</td></tr>');
  }finally{
   setBusy(false);
  }
 };
 searchInput?.addEventListener('input',applyFilter);
 statusFilter?.addEventListener('change',applyFilter);
 platformFilter?.addEventListener('change',applyFilter);
 searchInput?.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();load(false).catch(()=>{});}});
 searchBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 refreshBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 body?.addEventListener('click',async(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  const profileButton=target.closest('button[data-action="view-user-profile"][data-user-id]');
  if(profileButton instanceof HTMLButtonElement){
   await openAdminUserProfileModal(profileButton.dataset.userId);
   return;
  }
  const button=target.closest('button[data-action][data-id]');
  if(!(button instanceof HTMLButtonElement))return;
  const action=String(button.dataset.action||'');
  const id=String(button.dataset.id||'').trim();
  if(!id)return;
  button.disabled=true;
  try{
   if(action==='approve-campaign')await request(`/api/admin/campaigns/${encodeURIComponent(id)}/approve`,{method:'PATCH'});
   if(action==='reject-campaign')await request(`/api/admin/campaigns/${encodeURIComponent(id)}/reject`,{method:'PATCH'});
   if(action==='settle-campaign')await request(`/api/admin/campaigns/${encodeURIComponent(id)}/settle`,{method:'PATCH'});
   if(action==='delete-campaign'){
    toast('Admin delete option is disabled for safety. Use Stop & Settle instead.','error');
    return;
   }
   toast('Campaign status updated.');
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }finally{
   button.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function bindAdminWebsitesPage(){
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminWebsitesRefreshBtn');
 const searchInput=document.getElementById('adminWebsitesSearch');
 const searchBtn=document.getElementById('adminWebsitesSearchBtn');
 const statusFilter=document.getElementById('adminWebsitesStatusFilter');
 const volumeFilter=document.getElementById('adminWebsitesVolumeFilter');
 const body=document.getElementById('adminWebsitesBody');
 const statusText=document.getElementById('adminWebsitesLastUpdated');
 let allItems=[];
 const setBusy=(busy)=>{
  if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=busy;
  if(searchBtn instanceof HTMLButtonElement)searchBtn.disabled=busy;
  if(statusText instanceof HTMLElement)statusText.textContent=busy?'Refreshing websites...':`Last sync: ${new Date().toLocaleTimeString()}`;
 };
 const applyFilter=()=>{
  const term=adminFilterTerm(searchInput);
  const statusValue=adminSelectValue(statusFilter);
  const volumeValue=adminSelectValue(volumeFilter);
  const filtered=allItems.filter((item)=>{
   const requestedDailyAds=Math.max(0,Number(item?.requested_daily_ads||0));
   const matchesStatus=statusValue==='ALL'||String(item?.status||'').toUpperCase()===statusValue;
   const matchesVolume=
    volumeValue==='ALL'||
    (volumeValue==='NORMAL'&&requestedDailyAds>0&&requestedDailyAds<=WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT)||
    (volumeValue==='UNLIMITED'&&requestedDailyAds>WEBSITE_SELF_SERVICE_DAILY_ADS_LIMIT)||
    (volumeValue==='NOT_SUBMITTED'&&requestedDailyAds<=0);
   if(!matchesStatus||!matchesVolume)return false;
   if(!term)return true;
   return textMatch(item?.domain,term)||textMatch(item?.website_url,term)||textMatch(item?.user?.email,term)||textMatch(item?.user?.name,term)||textMatch(item?.status,term)||textMatch(item?.requested_daily_ads,term)||(Array.isArray(item?.ad_units)&&item.ad_units.some((rule)=>textMatch(rule?.name,term)||textMatch(rule?.platform,term)||textMatch(rule?.category,term)));
  });
  renderAdminWebsites(filtered);
 };
 const load=async(silent=false)=>{
  setBusy(true);
  try{
   const query=searchInput instanceof HTMLInputElement&&searchInput.value.trim()?`&search=${encodeURIComponent(searchInput.value.trim())}`:'';
   const data=extractData(await request(`/api/admin/websites?page=1&limit=100${query}`))||{};
   allItems=Array.isArray(data.websites)?data.websites:[];
   applyFilter();
  }catch(err){
   if(!silent)toast(errMsg(err),'error');
   if(body)body.innerHTML=DOMPurify.sanitize('<tr><td colspan="8" class="empty">Unable to load websites.</td></tr>');
  }finally{
   setBusy(false);
  }
 };
 searchInput?.addEventListener('input',applyFilter);
 statusFilter?.addEventListener('change',applyFilter);
 volumeFilter?.addEventListener('change',applyFilter);
 searchInput?.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();load(false).catch(()=>{});}});
 searchBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 refreshBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 body?.addEventListener('click',async(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  const profileButton=target.closest('button[data-action="view-user-profile"][data-user-id]');
  if(profileButton instanceof HTMLButtonElement){
   await openAdminUserProfileModal(profileButton.dataset.userId);
   return;
  }
  const button=target.closest('button[data-action][data-id]');
  if(!(button instanceof HTMLButtonElement))return;
  const action=String(button.dataset.action||'');
  const id=String(button.dataset.id||'').trim();
  if(!id)return;
  button.disabled=true;
  try{
   if(action==='approve-website')await request(`/api/admin/publishers/${encodeURIComponent(id)}/approve`,{method:'PATCH'});
   if(action==='reactivate-website')await request(`/api/admin/publishers/${encodeURIComponent(id)}/reactivate`,{method:'PATCH'});
   if(action==='reject-website')await request(`/api/admin/publishers/${encodeURIComponent(id)}/reject`,{method:'PATCH'});
   if(action==='suspend-website')await request(`/api/admin/publishers/${encodeURIComponent(id)}/ban`,{method:'PATCH'});
   if(action==='rescan-website'){
    const result=extractData(await request(`/api/admin/publishers/${encodeURIComponent(id)}/rescan-compliance`,{method:'POST'}))||{};
    toast(String(result.note||'Website compliance re-scan completed.'));
   }
   if(action==='delete-website'){
    toast('Admin delete option is disabled for safety. Use reject, suspend, or re-scan instead.','error');
    return;
   }
   if(action!=='rescan-website')toast('Website status updated.');
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }finally{
   button.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function bindAdminAdUnitsPage(){
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminAdUnitsRefreshBtn');
 const searchInput=document.getElementById('adminAdUnitsSearch');
 const searchBtn=document.getElementById('adminAdUnitsSearchBtn');
 const statusFilter=document.getElementById('adminAdUnitsStatusFilter');
 const platformFilter=document.getElementById('adminAdUnitsPlatformFilter');
 const body=document.getElementById('adminAdUnitsBody');
 const statusText=document.getElementById('adminAdUnitsLastUpdated');
 let allItems=[];
 const setBusy=(busy)=>{
  if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=busy;
  if(searchBtn instanceof HTMLButtonElement)searchBtn.disabled=busy;
  if(statusText instanceof HTMLElement)statusText.textContent=busy?'Refreshing delivery rules...':`Last sync: ${new Date().toLocaleTimeString()}`;
 };
 const applyFilter=()=>{
  const term=adminFilterTerm(searchInput);
  const statusValue=adminSelectValue(statusFilter);
  const platformValue=adminSelectValue(platformFilter);
  const filtered=allItems.filter((item)=>{
   const matchesStatus=statusValue==='ALL'||(statusValue==='ACTIVE'&&Boolean(item?.is_active))||(statusValue==='INACTIVE'&&!Boolean(item?.is_active));
   const matchesPlatform=platformValue==='ALL'||String(item?.platform||'').toUpperCase()===platformValue;
   if(!matchesStatus||!matchesPlatform)return false;
   if(!term)return true;
   return textMatch(item?.name,term)||textMatch(item?.placement,term)||textMatch(item?.size,term)||textMatch(item?.category,term)||textMatch(item?.publisher?.domain,term)||textMatch(item?.publisher?.website_url,term)||textMatch(item?.publisher?.user?.email,term)||textMatch(item?.publisher?.user?.name,term)||textMatch(item?.platform,term);
  });
  renderAdminAdUnits(filtered);
 };
 const load=async(silent=false)=>{
  setBusy(true);
  try{
   const query=searchInput instanceof HTMLInputElement&&searchInput.value.trim()?`&search=${encodeURIComponent(searchInput.value.trim())}`:'';
   const data=extractData(await request(`/api/admin/ad-units?page=1&limit=100${query}`))||{};
   allItems=Array.isArray(data.ad_units)?data.ad_units:[];
   applyFilter();
  }catch(err){
   if(!silent)toast(errMsg(err),'error');
   if(body)body.innerHTML=DOMPurify.sanitize('<tr><td colspan="7" class="empty">Unable to load delivery rules.</td></tr>');
  }finally{
   setBusy(false);
  }
 };
 searchInput?.addEventListener('input',applyFilter);
 statusFilter?.addEventListener('change',applyFilter);
 platformFilter?.addEventListener('change',applyFilter);
 searchInput?.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();load(false).catch(()=>{});}});
 searchBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 refreshBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 body?.addEventListener('click',async(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  const button=target.closest('button[data-action][data-id]');
  if(!(button instanceof HTMLButtonElement))return;
  const action=String(button.dataset.action||'');
  const id=String(button.dataset.id||'').trim();
  if(!id)return;
  button.disabled=true;
  try{
   if(action==='deactivate-ad-unit')await request(`/api/admin/ad-units/${encodeURIComponent(id)}/deactivate`,{method:'PATCH'});
   if(action==='activate-ad-unit')await request(`/api/admin/ad-units/${encodeURIComponent(id)}/activate`,{method:'PATCH'});
   if(action==='delete-ad-unit'){
    toast('Admin delete option is disabled for safety. Use suspend delivery instead.','error');
    return;
   }
   toast('Delivery rule updated.');
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }finally{
   button.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function bindAdminAccountDeletionsPage(){
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminAccountDeletionRefreshBtn');
 const searchInput=document.getElementById('adminAccountDeletionSearch');
 const searchBtn=document.getElementById('adminAccountDeletionSearchBtn');
 const statusFilter=document.getElementById('adminAccountDeletionStatus');
 const body=document.getElementById('adminAccountDeletionBody');
 const statusText=document.getElementById('adminAccountDeletionLastUpdated');
 let allItems=[];
 const setBusy=(busy)=>{
  if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=busy;
  if(searchBtn instanceof HTMLButtonElement)searchBtn.disabled=busy;
  if(statusText instanceof HTMLElement)statusText.textContent=busy?'Refreshing deletion queue...':`Last sync: ${new Date().toLocaleTimeString()}`;
 };
 const applyFilter=()=>{
  const term=adminFilterTerm(searchInput);
  const selected=String(statusFilter instanceof HTMLSelectElement?statusFilter.value:'OPEN').toUpperCase();
  const filtered=allItems.filter((item)=>{
   const status=String(item?.status||'').toUpperCase();
   const matchesStatus=selected==='ALL'||selected==='OPEN'?['PENDING','PROCESSING'].includes(status):selected==='CLOSED'?['APPROVED','REJECTED','CANCELLED'].includes(status):status===selected;
   if(!matchesStatus)return false;
   if(!term)return true;
   return textMatch(item?.user?.name,term)||textMatch(item?.user?.email,term)||textMatch(item?.user?.id,term)||textMatch(item?.status,term)||textMatch(item?.requested_identifier,term);
  });
  renderAdminAccountDeletionRequests(filtered);
 };
 const load=async(silent=false)=>{
  setBusy(true);
  try{
   const selected=String(statusFilter instanceof HTMLSelectElement?statusFilter.value:'OPEN').toUpperCase();
   const statusQuery=selected&&selected!=='ALL'?`&status=${encodeURIComponent(selected)}`:'';
   const searchQuery=searchInput instanceof HTMLInputElement&&searchInput.value.trim()?`&search=${encodeURIComponent(searchInput.value.trim())}`:'';
   const data=extractData(await request(`/api/admin/account-deletion-requests?page=1&limit=100${statusQuery}${searchQuery}`))||{};
   allItems=Array.isArray(data.requests)?data.requests:[];
   applyFilter();
  }catch(err){
   if(!silent)toast(errMsg(err),'error');
   if(body)body.innerHTML=DOMPurify.sanitize('<tr><td colspan="7" class="empty">Unable to load account deletion requests.</td></tr>');
  }finally{
   setBusy(false);
  }
 };
 searchInput?.addEventListener('input',applyFilter);
 searchInput?.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();load(false).catch(()=>{});}});
 searchBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 statusFilter?.addEventListener('change',()=>{load(false).catch(()=>{});});
 refreshBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 body?.addEventListener('click',async(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  const profileButton=target.closest('button[data-action="view-user-profile"][data-user-id]');
  if(profileButton instanceof HTMLButtonElement){
   await openAdminUserProfileModal(profileButton.dataset.userId);
   return;
  }
  const button=target.closest('button[data-action][data-id]');
  if(!(button instanceof HTMLButtonElement))return;
  const action=String(button.dataset.action||'');
  const id=String(button.dataset.id||'').trim();
  if(!id)return;
  button.disabled=true;
  try{
   if(action==='approve-account-deletion'){
    const response=extractData(await request(`/api/admin/account-deletion-requests/${encodeURIComponent(id)}/approve`,{method:'PATCH'}))||{};
    const payoutState=String(response.payout_state||'').toUpperCase();
    toast(payoutState==='PENDING'?'Refund transfer started. Account deletion will finish after payout confirmation.':'Account deletion request approved.');
   }
   if(action==='reject-account-deletion'){
    const note=window.prompt('Optional rejection note for the user:', 'Missing payout method or compliance issue')||'';
    await request(`/api/admin/account-deletion-requests/${encodeURIComponent(id)}/reject`,{method:'PATCH',body:{note}});
    toast('Account deletion request rejected.');
   }
   if(action==='delete-account-deletion'){
    toast('Admin delete option is disabled for safety. Keep the request history retained.','error');
    return;
   }
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }finally{
   button.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function bindAdminSupportTicketsPage(){
 bindCommonLayout();
 const refreshBtn=document.getElementById('adminSupportTicketsRefreshBtn');
 const searchInput=document.getElementById('adminSupportTicketsSearch');
 const searchBtn=document.getElementById('adminSupportTicketsSearchBtn');
 const statusFilter=document.getElementById('adminSupportTicketsStatus');
 const priorityFilter=document.getElementById('adminSupportTicketsPriority');
 const attachmentFilter=document.getElementById('adminSupportTicketsAttachment');
 const slaFilter=document.getElementById('adminSupportTicketsSla');
 const slaSummary=document.getElementById('adminSupportSlaSummary');
 const bulkDeleteBtn=document.getElementById('adminSupportTicketsBulkDeleteBtn');
 const selectAll=document.getElementById('adminSupportTicketsSelectAll');
 const body=document.getElementById('adminSupportTicketsBody');
 const statusText=document.getElementById('adminSupportTicketsLastUpdated');
 const healthText=document.getElementById('supportQueueHealth');
 const triageToggle=document.getElementById('supportTriageToggle');
 const triageNext=document.getElementById('supportTriageNext');
 const triageFirst=document.getElementById('supportTriageFirst');
 let loadSequence=0;
 let triageMode=false,triageCursor=null,nextTriageCursor=null;
 const loadHealth=async()=>{
  if(!healthText)return;
  try{
   const health=extractData(await request('/api/admin/support-tickets/queue-health'))||{};
   healthText.textContent='Open: '+Number(health.open||0)+' | Overdue: '+Number(health.overdue||0);
  }catch{healthText.textContent='Queue health is temporarily unavailable.';}
 };
 const triagePath=()=>{
  const params=new URLSearchParams({limit:'25'});
  const priority=adminSelectValue(priorityFilter,'ALL');
  if(priority!=='ALL')params.set('priority',priority);
  if(triageCursor)params.set('cursor',triageCursor);
  return '/api/admin/support-tickets/triage?'+params.toString();
 };
 let latestItems=[];
 const selectedIds=new Set();

 const syncSelectionUi=()=>{
  const visibleIds=latestItems.map((item)=>String(item?.id||'').trim()).filter(Boolean);
  const selectedVisible=visibleIds.filter((id)=>selectedIds.has(id));
  if(selectAll instanceof HTMLInputElement){
   selectAll.checked=visibleIds.length>0&&selectedVisible.length===visibleIds.length;
   selectAll.indeterminate=selectedVisible.length>0&&selectedVisible.length<visibleIds.length;
  }
  if(bulkDeleteBtn instanceof HTMLButtonElement){
   bulkDeleteBtn.disabled=selectedVisible.length===0;
   bulkDeleteBtn.textContent=selectedVisible.length>0?`Delete Selected (${selectedVisible.length})`:'Delete Selected';
  }
 };

 const applySelectedRows=()=>{
  body?.querySelectorAll('input[data-ticket-select][data-id]').forEach((input)=>{
   if(!(input instanceof HTMLInputElement))return;
   const id=String(input.dataset.id||'').trim();
   input.checked=selectedIds.has(id);
  });
  syncSelectionUi();
 };

 const buildQuery=()=>{
  const parts=['page=1','limit=100'];
  const status=adminSelectValue(statusFilter,'ALL');
  const priority=adminSelectValue(priorityFilter,'ALL');
  const attachment=adminSelectValue(attachmentFilter,'ALL');
  const sla=adminSelectValue(slaFilter,'ALL');
  const search=String(searchInput instanceof HTMLInputElement?searchInput.value:'').trim();
  if(status!=='ALL')parts.push(`status=${encodeURIComponent(status)}`);
  if(priority!=='ALL')parts.push(`priority=${encodeURIComponent(priority)}`);
  if(attachment==='WITH_FILE')parts.push('has_attachment=true');
  if(attachment==='NO_FILE')parts.push('has_attachment=false');
  if(sla!=='ALL')parts.push(`sla=${encodeURIComponent(sla)}`);
  if(search)parts.push(`search=${encodeURIComponent(search)}`);
  return `/api/admin/support-tickets?${parts.join('&')}`;
 };

 const load=async(silent=false)=>{
  try{
   if(refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=true;
   const data=extractData(await request(triageMode?triagePath():buildQuery()))||{};
   if(sequence!==loadSequence)return;
   nextTriageCursor=triageMode?data.next_cursor:null;
   if(triageNext instanceof HTMLButtonElement)triageNext.style.display=nextTriageCursor?"":"none";
   if(triageFirst instanceof HTMLButtonElement)triageFirst.style.display=triageMode&&triageCursor?"":"none";
   void loadHealth();
   latestItems=Array.isArray(data.tickets)?data.tickets:[];
   if(slaSummary instanceof HTMLElement&&data.sla_summary){
    const counts=data.sla_summary;
    slaSummary.textContent=`All active tickets · Overdue: ${counts.overdue} · Due soon: ${counts.due_soon} · On track: ${counts.on_track}`;
   }
   const visibleIdSet=new Set(latestItems.map((item)=>String(item?.id||'').trim()).filter(Boolean));
   Array.from(selectedIds).forEach((id)=>{if(!visibleIdSet.has(id))selectedIds.delete(id);});
   renderAdminSupportTickets(latestItems);
   body.querySelectorAll('tr').forEach(row=>{
    const id=row.querySelector('[data-ticket-select]')?.dataset.id;
    const actions=row.querySelector('.ticket-admin-actions .action-row');
    if(!id||!actions)return;
    const button=document.createElement('button');button.type='button';button.className='btn btn-light';
    button.textContent='Conversation';button.dataset.supportConversation=id;actions.prepend(button);
   });
   applySelectedRows();
   if(statusText instanceof HTMLElement)statusText.textContent=`Last sync: ${new Date().toLocaleTimeString()} | Showing ${latestItems.length} of ${Number(data.total||latestItems.length).toLocaleString()} tickets`;
  }catch(err){
   if(body)body.innerHTML=DOMPurify.sanitize('<tr><td colspan="7" class="empty">Unable to load support tickets.</td></tr>');
   if(!silent)toast(errMsg(err),'error');
  }finally{
   if(sequence===loadSequence&&refreshBtn instanceof HTMLButtonElement)refreshBtn.disabled=false;
   syncSelectionUi();
  }
 };

 triageToggle?.addEventListener('click',()=>{
  triageMode=!triageMode;triageCursor=null;nextTriageCursor=null;
  if(triageToggle){triageToggle.textContent=triageMode?'Show all tickets':'Show overdue';triageToggle.setAttribute('aria-pressed',String(triageMode));}
  [searchInput,searchBtn,statusFilter,attachmentFilter].forEach(el=>{if(el)el.disabled=triageMode;});
  if(triageNext)triageNext.style.display="none";
  if(triageFirst)triageFirst.style.display="none";
  load(false).catch(()=>{});
 });
 triageFirst?.addEventListener('click',()=>{triageCursor=null;load(false).catch(()=>{});});
 triageNext?.addEventListener('click',()=>{if(nextTriageCursor){triageCursor=nextTriageCursor;load(false).catch(()=>{});}});
 searchInput?.addEventListener('keydown',(event)=>{if(event.key==='Enter'){event.preventDefault();load(false).catch(()=>{});}});
 searchBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 refreshBtn?.addEventListener('click',()=>{load(false).catch(()=>{});});
 statusFilter?.addEventListener('change',()=>{load(false).catch(()=>{});});
 priorityFilter?.addEventListener('change',()=>{triageCursor=null;load(false).catch(()=>{});});
 attachmentFilter?.addEventListener('change',()=>{load(false).catch(()=>{});});
 slaFilter?.addEventListener('change',()=>{load(false).catch(()=>{});});
 selectAll?.addEventListener('change',()=>{
  const visibleIds=latestItems.map((item)=>String(item?.id||'').trim()).filter(Boolean);
  if(selectAll instanceof HTMLInputElement&&selectAll.checked)visibleIds.forEach((id)=>selectedIds.add(id));
  else visibleIds.forEach((id)=>selectedIds.delete(id));
  applySelectedRows();
 });
 bulkDeleteBtn?.addEventListener('click',async()=>{
  const ids=Array.from(selectedIds);
  if(!ids.length)return;
  if(!confirm(`Delete ${ids.length} selected support ticket(s)? This cannot be undone.`))return;
  try{
   await request('/api/admin/support-tickets/bulk-delete',{method:'POST',body:{ids}});
   ids.forEach((id)=>selectedIds.delete(id));
   toast('Selected support tickets deleted.');
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }
 });
 body?.addEventListener('change',(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLInputElement))return;
  if(target.matches('input[data-ticket-select][data-id]')){
   const id=String(target.dataset.id||'').trim();
   if(!id)return;
   if(target.checked)selectedIds.add(id);
   else selectedIds.delete(id);
   syncSelectionUi();
  }
 });
 body?.addEventListener('click',async(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  const profileButton=target.closest('button[data-action="view-user-profile"][data-user-id]');
  if(profileButton instanceof HTMLButtonElement){
   await openAdminUserProfileModal(profileButton.dataset.userId);
   return;
  }
  const actionButton=target.closest('button[data-action][data-id]');
  if(!(actionButton instanceof HTMLButtonElement))return;
  const action=String(actionButton.dataset.action||'').trim();
  const id=String(actionButton.dataset.id||'').trim();
  if(!id)return;
  actionButton.disabled=true;
  try{
   if(action==='save-support-ticket'){
    const row=actionButton.closest('tr');
    const statusValue=String(row?.querySelector('[data-ticket-status]')?.value||'OPEN').trim().toUpperCase();
    const priorityValue=String(row?.querySelector('[data-ticket-priority]')?.value||'MEDIUM').trim().toUpperCase();
    const noteValue=String(row?.querySelector('[data-ticket-note]')?.value||'').trim();
    await request(`/api/admin/support-tickets/${encodeURIComponent(id)}`,{method:'PATCH',body:{status:statusValue,priority:priorityValue,admin_note:noteValue||'',expected_updated_at:actionButton.dataset.updatedAt||undefined}});
    toast('Support ticket updated.');
   }
   if(action==='delete-support-ticket'){
    if(!confirm('Delete this support ticket permanently?'))return;
    await request('/api/admin/support-tickets/bulk-delete',{method:'POST',body:{ids:[id]}});
    selectedIds.delete(id);
    toast('Support ticket deleted.');
   }
   await load(true);
  }catch(err){
   toast(errMsg(err),'error');
  }finally{
   actionButton.disabled=false;
  }
 });
 load(false).catch(()=>{});
 startPageAutoRefresh(()=>load(true));
}

function bindSettingsPage(){
 bindCommonLayout();
 const role=currentSessionRole();
 const supportTicketForm=document.getElementById('supportTicketForm');
 const supportTicketAttachment=document.getElementById('supportTicketAttachment');
 const complianceAgreementScanner=document.getElementById('complianceAgreementScanner');
 const complianceAgreementScannerDoneBtn=document.getElementById('complianceAgreementScannerDoneBtn');
 const complianceAgreementScannerTitle=document.getElementById('complianceAgreementScannerTitle');
 const complianceAgreementScannerSubtitle=document.getElementById('complianceAgreementScannerSubtitle');
 const complianceAgreementScannerProgressLabel=document.getElementById('complianceAgreementScannerProgressLabel');
 const complianceAgreementScannerProgressMeta=document.getElementById('complianceAgreementScannerProgressMeta');
 const complianceAgreementScannerProgressFill=document.getElementById('complianceAgreementScannerProgressFill');
 const complianceAgreementScannerItems=document.getElementById('complianceAgreementScannerItems');
 const complianceAgreementScannerMode=document.getElementById('complianceAgreementScannerMode');
 const complianceAgreementScannerConnected=document.getElementById('complianceAgreementScannerConnected');
 const complianceAgreementScannerMissing=document.getElementById('complianceAgreementScannerMissing');
 const complianceAgreementScannerAccount=document.getElementById('complianceAgreementScannerAccount');
 const complianceAgreementScannerStream=document.getElementById('complianceAgreementScannerStream');
 const complianceAgreementScannerConsoleState=document.getElementById('complianceAgreementScannerConsoleState');
 let complianceAgreementScannerRunning=false;
 let complianceAgreementScannerItemsState=[];
 const setBooleanSelectValue=(id,value)=>{
  const node=document.getElementById(id);
  if(node instanceof HTMLSelectElement)node.value=Boolean(value)?'true':'false';
 };
 const setComplianceAgreementScannerOpen=(open)=>{
  if(!(complianceAgreementScanner instanceof HTMLElement))return;
  complianceAgreementScanner.classList.toggle('hidden',!open);
  complianceAgreementScanner.setAttribute('aria-hidden',open?'false':'true');
  document.body.classList.toggle('website-verification-scan-open',open);
 };
 const resetComplianceAgreementScanner=()=>{
  complianceAgreementScannerItemsState=[];
  if(complianceAgreementScannerTitle instanceof HTMLElement)complianceAgreementScannerTitle.textContent='Agreement acceptance and verification';
  if(complianceAgreementScannerSubtitle instanceof HTMLElement)complianceAgreementScannerSubtitle.textContent='Agreement controls save honge, verify honge, aur phir live compliance scan green/red status ke saath dikhaya jayega.';
  if(complianceAgreementScannerProgressLabel instanceof HTMLElement)complianceAgreementScannerProgressLabel.textContent='Preparing compliance scan...';
  if(complianceAgreementScannerProgressMeta instanceof HTMLElement)complianceAgreementScannerProgressMeta.textContent='0 / 0 checks completed';
  if(complianceAgreementScannerProgressFill instanceof HTMLElement)complianceAgreementScannerProgressFill.style.width='0%';
  if(complianceAgreementScannerItems instanceof HTMLElement)complianceAgreementScannerItems.innerHTML=DOMPurify.sanitize('');
  if(complianceAgreementScannerMode instanceof HTMLElement)complianceAgreementScannerMode.textContent='Compliance Scan';
  if(complianceAgreementScannerConnected instanceof HTMLElement)complianceAgreementScannerConnected.textContent='0';
  if(complianceAgreementScannerMissing instanceof HTMLElement)complianceAgreementScannerMissing.textContent='0';
  if(complianceAgreementScannerAccount instanceof HTMLElement)complianceAgreementScannerAccount.textContent='-';
  if(complianceAgreementScannerStream instanceof HTMLElement)complianceAgreementScannerStream.innerHTML=DOMPurify.sanitize('');
  if(complianceAgreementScannerConsoleState instanceof HTMLElement)complianceAgreementScannerConsoleState.textContent='Waiting';
  if(complianceAgreementScannerDoneBtn instanceof HTMLButtonElement){
   complianceAgreementScannerDoneBtn.disabled=true;
   complianceAgreementScannerDoneBtn.textContent='Done';
  }
 };
 const appendComplianceAgreementStream=(message)=>{
  if(!(complianceAgreementScannerStream instanceof HTMLElement))return;
  const line=document.createElement('div');
  line.className='website-verification-stream-line';
  line.textContent=String(message||'').trim();
  complianceAgreementScannerStream.prepend(line);
 };
 const setComplianceAgreementConsoleState=(value)=>{
  if(complianceAgreementScannerConsoleState instanceof HTMLElement)complianceAgreementScannerConsoleState.textContent=String(value||'').trim()||'Waiting';
 };
 const updateComplianceAgreementSummary=(activeLabel='')=>{
  const items=Array.isArray(complianceAgreementScannerItemsState)?complianceAgreementScannerItemsState:[];
  const total=items.length;
  const completed=items.filter((item)=>item&&['connected','missing'].includes(String(item.status||''))).length;
  const connectedCount=items.filter((item)=>item&&String(item.status||'')==='connected').length;
  const missingCount=items.filter((item)=>item&&String(item.status||'')==='missing').length;
  const progress=total?Math.max(0,Math.min(100,Math.round((completed/total)*100))):0;
  if(complianceAgreementScannerConnected instanceof HTMLElement)complianceAgreementScannerConnected.textContent=String(connectedCount);
  if(complianceAgreementScannerMissing instanceof HTMLElement)complianceAgreementScannerMissing.textContent=String(missingCount);
  if(complianceAgreementScannerProgressMeta instanceof HTMLElement)complianceAgreementScannerProgressMeta.textContent=`${completed} / ${total} checks completed`;
  if(complianceAgreementScannerProgressFill instanceof HTMLElement)complianceAgreementScannerProgressFill.style.width=`${progress}%`;
  if(complianceAgreementScannerProgressLabel instanceof HTMLElement){
   complianceAgreementScannerProgressLabel.textContent=activeLabel||(
    total&&completed>=total
     ?'Compliance scan completed. Verified aur incomplete controls neeche dikh rahe hain.'
     :'Running compliance agreement scan...'
   );
  }
 };
 const renderComplianceAgreementScannerItems=(items)=>{
  complianceAgreementScannerItemsState=Array.isArray(items)?items.map((item)=>({...item,status:'queued'})):[];
  if(!(complianceAgreementScannerItems instanceof HTMLElement)){
   updateComplianceAgreementSummary();
   return;
  }
  complianceAgreementScannerItems.innerHTML=DOMPurify.sanitize(complianceAgreementScannerItemsState.map((item,index)=>`<article class="website-verification-scan-item" data-compliance-scan-index="${index}"><span class="website-verification-scan-dot" aria-hidden="true"></span><div class="website-verification-scan-copy"><strong>${esc(item.label||'Control')}</strong><p>${esc(item.description||'Preparing compliance check.')}</p><small>${esc(item.detail||'Queued for verification')}</small></div><div class="website-verification-scan-state"><span class="website-verification-scan-badge">Queued</span></div></article>`).join(''));
  updateComplianceAgreementSummary();
 };
 const setComplianceAgreementScannerItemStatus=(index,status,nextDetail='')=>{
  const item=complianceAgreementScannerItemsState[index];
  if(!item)return;
  item.status=status;
  if(nextDetail)item.detail=String(nextDetail||'').trim();
  if(!(complianceAgreementScannerItems instanceof HTMLElement)){
   updateComplianceAgreementSummary();
   return;
  }
  const row=complianceAgreementScannerItems.querySelector(`[data-compliance-scan-index="${index}"]`);
  if(!(row instanceof HTMLElement)){
   updateComplianceAgreementSummary();
   return;
  }
  row.classList.remove('is-visible','is-scanning','is-connected','is-missing');
  row.classList.add('is-visible');
  if(status==='scanning')row.classList.add('is-scanning');
  if(status==='connected')row.classList.add('is-connected');
  if(status==='missing')row.classList.add('is-missing');
  const badge=row.querySelector('.website-verification-scan-badge');
  if(badge instanceof HTMLElement){
    badge.classList.remove('is-scanning','is-connected','is-missing');
    if(status==='scanning'){
      badge.classList.add('is-scanning');
      badge.textContent='Scanning';
    }else if(status==='connected'){
      badge.classList.add('is-connected');
      badge.textContent='Verified';
    }else if(status==='missing'){
      badge.classList.add('is-missing');
      badge.textContent='Incomplete';
    }else{
      badge.textContent='Queued';
    }
  }
  const detailNode=row.querySelector('small');
  if(detailNode instanceof HTMLElement)detailNode.textContent=item.detail||'';
  updateComplianceAgreementSummary(status==='scanning'?`Scanning ${item.label}...`:'');
 };
 const complianceAgreementDelay=(ms)=>new Promise((resolve)=>window.setTimeout(resolve,ms));
 const closeComplianceAgreementScanner=()=>{
  if(complianceAgreementScannerRunning)return;
  setComplianceAgreementScannerOpen(false);
 };
 const buildComplianceAgreementItems=(profile)=>{
  const cookieEnabled=Boolean(profile?.cookie_personalization_opt_in);
  const gdprEnabled=Boolean(profile?.gdpr_consent);
  const ccpaEnabled=Boolean(profile?.ccpa_do_not_sell);
  return [
   {
    label:'Personalization Basis',
    description:'Consent-based personalization agreement acceptance status.',
    detail:cookieEnabled?'Accepted and verified for personalization mode.':'Not accepted. Contextual-only mode remains active.',
    connected:cookieEnabled,
   },
   {
    label:'EU Consent Posture',
    description:'GDPR / EU consent control acceptance state.',
    detail:gdprEnabled?'Accepted and verified for EU consent mode.':'Not accepted. EU consent mode is incomplete.',
    connected:gdprEnabled,
   },
   {
    label:'California Consumer Choice',
    description:'Do Not Sell / Share compliance control acceptance state.',
    detail:ccpaEnabled?'Accepted and verified for California choice mode.':'Not accepted. California consumer choice is incomplete.',
    connected:ccpaEnabled,
   },
   {
    label:'Account Compliance Sync',
    description:'Saved agreement controls are synced to your live account profile.',
    detail:'Compliance controls saved and verified on the current account profile.',
    connected:true,
   },
  ];
 };
 const runComplianceAgreementScanner=async(values)=>{
  if(complianceAgreementScannerRunning){
   toast('Compliance scan already running. Please wait for it to complete.');
   return null;
  }
  resetComplianceAgreementScanner();
  if(complianceAgreementScannerAccount instanceof HTMLElement)complianceAgreementScannerAccount.textContent=String(state.user?.email||state.user?.name||'-').trim()||'-';
  setComplianceAgreementScannerOpen(true);
  complianceAgreementScannerRunning=true;
  setComplianceAgreementConsoleState('Saving');
  appendComplianceAgreementStream('Saving compliance agreement controls.');
  try{
   await request('/api/auth/compliance',{method:'PATCH',body:{
    cookie_personalization_opt_in:Boolean(values.cookie_personalization_opt_in),
    gdpr_consent:Boolean(values.gdpr_consent),
    ccpa_do_not_sell:Boolean(values.ccpa_do_not_sell),
   }});
   appendComplianceAgreementStream('Agreement controls saved. Refreshing account profile.');
   const latestProfile=extractData(await request('/api/auth/me'));
   applySettingsProfile(latestProfile);
   const items=buildComplianceAgreementItems(latestProfile);
   renderComplianceAgreementScannerItems(items);
   setComplianceAgreementConsoleState('Scanning');
   for(let index=0;index<items.length;index+=1){
    const item=items[index];
    setComplianceAgreementScannerItemStatus(index,'scanning',item.description);
    appendComplianceAgreementStream(`Verifying ${item.label.toLowerCase()}...`);
    await complianceAgreementDelay(170);
    setComplianceAgreementScannerItemStatus(index,item.connected?'connected':'missing',item.detail);
    appendComplianceAgreementStream(`${item.label}: ${item.connected?'verified':'incomplete'}${item.detail?` | ${item.detail}`:''}`);
    await complianceAgreementDelay(110);
   }
   setComplianceAgreementConsoleState('Complete');
   updateComplianceAgreementSummary('Compliance scan completed. Review verified and incomplete controls below.');
   if(complianceAgreementScannerDoneBtn instanceof HTMLButtonElement){
    complianceAgreementScannerDoneBtn.disabled=false;
    complianceAgreementScannerDoneBtn.textContent='Done';
   }
   const hasIncomplete=items.some((item)=>!item.connected);
   toast(hasIncomplete?'Compliance controls updated. Some agreement items are still incomplete.':'Compliance agreement controls accepted and verified.');
   return latestProfile;
  }catch(err){
   setComplianceAgreementConsoleState('Issue found');
   appendComplianceAgreementStream(`Compliance scan stopped: ${errMsg(err)}`);
   if(complianceAgreementScannerDoneBtn instanceof HTMLButtonElement){
    complianceAgreementScannerDoneBtn.disabled=false;
    complianceAgreementScannerDoneBtn.textContent='Done';
   }
   throw err;
  }finally{
   complianceAgreementScannerRunning=false;
  }
 };
 const applySettingsProfile=(profile,issuedApiKey='')=>{
  if(document.getElementById('settingsName'))document.getElementById('settingsName').value=profile?.name||'';
  if(document.getElementById('settingsEmail'))document.getElementById('settingsEmail').value=profile?.email||'';
  if(document.getElementById('apiKey2faEnabled'))document.getElementById('apiKey2faEnabled').checked=Boolean(profile?.api_key_2fa_enabled);
  setBooleanSelectValue('cookiePersonalizationOptIn',profile?.cookie_personalization_opt_in);
  setBooleanSelectValue('gdprConsent',profile?.gdpr_consent);
  setBooleanSelectValue('ccpaDoNotSell',profile?.ccpa_do_not_sell);
  state.accountDeletionRequest=Array.isArray(profile?.account_deletion_requests)&&profile.account_deletion_requests.length?profile.account_deletion_requests[0]:null;
  renderSettingsAccountDeletion(state.accountDeletionRequest);
  renderSecurityApiKeyStatus(profile,issuedApiKey);
 };
 const refreshAccountDeletion=async()=>{
  try{
   state.accountDeletionRequest=extractData(await request('/api/auth/account-deletion-request'))||null;
   renderSettingsAccountDeletion(state.accountDeletionRequest);
  }catch(err){
   renderSettingsAccountDeletion(null);
   toast(errMsg(err));
  }
 };
 const supportHistoryMore=document.getElementById('supportHistoryMore');
 let supportHistory=[],supportCursor=null,supportGeneration=0;
 const refreshSupportTickets=async(silent=true)=>{
  const generation=++supportGeneration;
  supportCursor=null;
  if(supportHistoryMore){supportHistoryMore.hidden=true;supportHistoryMore.disabled=false;}
  try{
   const data=extractData(await request('/api/support/tickets?limit=24'))||{};
   if(generation!==supportGeneration)return;
   supportHistory=Array.isArray(data.tickets)?data.tickets:[];
   supportCursor=data.next_cursor||null;
   renderSettingsSupportTickets(supportHistory);
   if(supportHistoryMore)supportHistoryMore.hidden=!supportCursor;
  }catch(err){
   if(generation!==supportGeneration)return;
   supportHistory=[];
   renderSettingsSupportTickets([]);
   if(!silent)toast(errMsg(err),'error');
  }
 };
 supportHistoryMore?.addEventListener('click',async()=>{
  if(!supportCursor||supportHistoryMore.disabled)return;
  const generation=supportGeneration,cursor=supportCursor;
  supportHistoryMore.disabled=true;
  try{
   const data=extractData(await request('/api/support/tickets?limit=24&cursor='+encodeURIComponent(cursor)))||{};
   if(generation!==supportGeneration)return;
   const seen=new Set(supportHistory.map(item=>item.id));
   supportHistory.push(...(Array.isArray(data.tickets)?data.tickets:[]).filter(item=>!seen.has(item.id)));
   supportCursor=data.next_cursor||null;
   renderSettingsSupportTickets(supportHistory);
   supportHistoryMore.hidden=!supportCursor;
  }catch(err){if(generation===supportGeneration)toast(errMsg(err),'error');}
  finally{if(generation===supportGeneration)supportHistoryMore.disabled=false;}
 });
 request('/api/auth/me').then(r=>{
 const d=extractData(r);
  applySettingsProfile(d);
 }).catch(e=>toast(errMsg(e)));
 refreshAccountDeletion().catch(()=>{});
 refreshSupportTickets(true).catch(()=>{});
 if(role==='ADMIN'){
  const domains=document.getElementById('domainsList');
  if(domains)domains.innerHTML=DOMPurify.sanitize('<p>Domain onboarding is available in publisher workspace only.</p>');
 }else{
  (async()=>{
   try{
    await loadWebsites();
    renderSettingsDomains(state.websites);
   }catch(err){
    if(isMissingPublisherProfileError(err)){renderSettingsDomains([]);return;}
    toast(errMsg(err));
   }
  })();
 }
 document.getElementById('domainsList')?.addEventListener('click',async(e)=>{
  const target=e.target;
  if(!(target instanceof HTMLElement))return;
  if(target.dataset.action!=='settings-delete-website')return;
  const id=String(target.dataset.id||'').trim();
  if(!id)return;
  if(!confirm('Unlink this website? All related ad units will also be removed.'))return;
  try{
   await request(`/api/publishers/websites/${encodeURIComponent(id)}`,{method:'DELETE'});
   await loadWebsites();
   renderSettingsDomains(state.websites);
   toast('Website unlinked successfully.');
  }catch(err){toast(errMsg(err));}
 });
 complianceAgreementScannerDoneBtn?.addEventListener('click',()=>closeComplianceAgreementScanner());
 complianceAgreementScanner?.addEventListener('click',(event)=>{
  const target=event.target;
  if(!(target instanceof HTMLElement))return;
  if(target.dataset.action==='close-compliance-scanner')closeComplianceAgreementScanner();
 });
 document.addEventListener('keydown',(event)=>{
  if(event.key==='Escape'&&complianceAgreementScanner instanceof HTMLElement&&!complianceAgreementScanner.classList.contains('hidden')){
   if(complianceAgreementScannerRunning)return;
   closeComplianceAgreementScanner();
  }
 });
 document.getElementById('profileForm')?.addEventListener('submit',async(e)=>{e.preventDefault();const formEl=getFormFromEvent(e);if(!formEl)return;const v=formToObject(formEl);try{await request('/api/auth/me',{method:'PATCH',body:{name:v.name}});toast('Profile updated.');}catch(err){toast(errMsg(err));}});
 document.getElementById('accountDeletionForm')?.addEventListener('submit',async(e)=>{e.preventDefault();const formEl=getFormFromEvent(e);if(!formEl)return;const v=formToObject(formEl);const identifier=String(v.account_identifier||'').trim();const password=String(v.password||'');if(!identifier||!password){toast('Enter your account ID/email and password.');return;}if(!confirm('Submit account deletion request for admin approval? This will start an irreversible review workflow.'))return;try{await request('/api/auth/account-deletion-request',{method:'POST',body:{account_identifier:identifier,password}});safeFormReset(formEl);await refreshAccountDeletion();toast('Account deletion request submitted.');}catch(err){toast(errMsg(err));}});
 document.getElementById('cancelAccountDeletionBtn')?.addEventListener('click',async()=>{if(!confirm('Cancel the pending account deletion request?'))return;try{await request('/api/auth/account-deletion-request/cancel',{method:'POST'});await refreshAccountDeletion();toast('Account deletion request cancelled.');}catch(err){toast(errMsg(err));}});
 document.getElementById('firebaseSettingsResetBtn')?.addEventListener('click',async()=>{const profileEmail=String(document.getElementById('settingsEmail')&&document.getElementById('settingsEmail').value||state.user&&state.user.email||'').trim();if(!profileEmail){toast('Email not found for Firebase reset.');return;}try{await firebaseSendPasswordResetEmail(profileEmail);toast('Firebase reset link sent. Check inbox and spam folder.');}catch(err){toast(errMsg(err));}});
 document.getElementById('security2faForm')?.addEventListener('submit',async(e)=>{e.preventDefault();const formEl=getFormFromEvent(e);if(!formEl)return;const v=formToObject(formEl);const enabled=isChecked(v.api_key_2fa_enabled);try{const data=extractData(await request('/api/auth/security',{method:'PATCH',body:{api_key_2fa_enabled:enabled}}))||{};if(state.user&&data?.token)saveSession(data.token,state.user);const latest=extractData(await request('/api/auth/me'));applySettingsProfile(latest,String(data.login_api_key||''));toast(enabled?'Two-Step Security enabled. Save the new login API key shown on this page.':'Two-Step Security disabled.');}catch(err){toast(errMsg(err));}});
 document.getElementById('rotateLoginApiKeyBtn')?.addEventListener('click',async()=>{if(!confirm('Rotate login API key now? Your old key will stop working immediately.'))return;try{const data=extractData(await request('/api/auth/login-api-key/rotate',{method:'POST'}))||{};if(state.user&&data?.token)saveSession(data.token,state.user);const latest=extractData(await request('/api/auth/me'));applySettingsProfile(latest,String(data.login_api_key||''));toast('Login API key rotated. Save the new key now.');}catch(err){toast(errMsg(err));}});
 document.getElementById('complianceForm')?.addEventListener('submit',async(e)=>{e.preventDefault();const formEl=getFormFromEvent(e);if(!formEl)return;const v=formToObject(formEl);try{await runComplianceAgreementScanner({cookie_personalization_opt_in:String(v.cookie_personalization_opt_in||'false')==='true',gdpr_consent:String(v.gdpr_consent||'false')==='true',ccpa_do_not_sell:String(v.ccpa_do_not_sell||'false')==='true'});}catch(err){toast(errMsg(err));}});
 document.getElementById('logoutAllBtn')?.addEventListener('click',async()=>{if(!confirm('Logout all sessions?'))return;await request('/api/auth/logout-all',{method:'POST'});clearSession();navigateReplace('login.html');});
 supportTicketForm?.addEventListener('submit',async(e)=>{e.preventDefault();const formEl=getFormFromEvent(e);if(!formEl)return;const submitBtn=formEl.querySelector('button[type="submit"]');const v=formToObject(formEl);const subject=String(v.subject||'').trim();const category=String(v.category||'GENERAL').trim().toUpperCase();const priority=String(v.priority||'MEDIUM').trim().toUpperCase();const message=String(v.message||'').trim();if(!subject||!message){setMessage('supportTicketMessage','Enter a subject and problem details first.',true);return;}try{if(submitBtn instanceof HTMLButtonElement)submitBtn.disabled=true;setMessage('supportTicketMessage','Submitting ticket...',false);let attachmentUrl='';let attachmentKind='';let attachmentName='';let attachmentSize=0;const fileInput=supportTicketAttachment instanceof HTMLInputElement?supportTicketAttachment:null;const file=fileInput&&fileInput.files&&fileInput.files[0]?fileInput.files[0]:null;if(file){attachmentUrl=await uploadCampaignMedia(file);attachmentKind=detectCreativeAssetKindFromFile(file);attachmentName=String(file.name||'').trim();attachmentSize=Number(file.size||0);}await request('/api/support/tickets',{method:'POST',body:{subject,category,priority,message,attachment_url:attachmentUrl||undefined,attachment_kind:attachmentKind||undefined,attachment_name:attachmentName||undefined,attachment_size:attachmentSize||undefined}});safeFormReset(formEl);setMessage('supportTicketMessage','Ticket submitted successfully. Our team can now review it with your attachment.',false);await refreshSupportTickets(false);toast('Support ticket submitted.');}catch(err){setMessage('supportTicketMessage',errMsg(err),true);}finally{hidePageLoader(0);if(submitBtn instanceof HTMLButtonElement)submitBtn.disabled=false;}});
 if(String(window.location.hash||'').replace(/^#/,'').trim()==='supportTicketSection'){
  window.setTimeout(()=>{document.getElementById('supportTicketSection')?.scrollIntoView({behavior:'smooth',block:'start'});},120);
 }
}

let deferredInstallPromptEvent=null;

function bindInstallPromptButton(){
 const installBtn=document.getElementById('installAppBtn');
 if(!(installBtn instanceof HTMLButtonElement))return;
 const setVisible=(visible)=>{
  installBtn.hidden=!visible;
  installBtn.style.display=visible?'inline-flex':'none';
 };
 setVisible(false);

 window.addEventListener('beforeinstallprompt',(event)=>{
  deferredInstallPromptEvent=event;
  setVisible(true);
 });

 window.addEventListener('appinstalled',()=>{
  deferredInstallPromptEvent=null;
  setVisible(false);
  toast('App installed successfully.');
 });

 installBtn.addEventListener('click',async()=>{
  if(!deferredInstallPromptEvent){
   toast('Install option is not available yet on this browser/device.');
   return;
  }

  try{
   deferredInstallPromptEvent.prompt();
   if(deferredInstallPromptEvent.userChoice){
    await deferredInstallPromptEvent.userChoice;
   }
  }catch{
   toast('Install prompt could not be opened right now.');
  }finally{
   deferredInstallPromptEvent=null;
   setVisible(false);
  }
 });
}

function registerPwa(){
 if(typeof window==='undefined'||typeof navigator==='undefined')return;
 if(!('serviceWorker' in navigator))return;
 window.addEventListener('load',()=>{
  navigator.serviceWorker.getRegistrations()
   .then((registrations)=>Promise.all(registrations.map((registration)=>registration.unregister())))
   .catch(()=>{});
  if(typeof caches!=='undefined'&&typeof caches.keys==='function'){
   caches.keys()
    .then((keys)=>Promise.all(keys.filter((key)=>String(key||'').startsWith('zynclick-static-')).map((key)=>caches.delete(key))))
    .catch(()=>{});
  }
  },{once:true});
}

window.addEventListener('beforeunload',()=>{
 stopPageAutoRefresh();
 stopNotificationCenter();
 stopSessionHeartbeat();
});

function showSessionVerificationError(){
 window.ZynWorkspaceBoot?.ready();
 const panel=document.createElement('main');
 panel.className='session-verification-error';
 const heading=document.createElement('h1');
 heading.textContent='Unable to verify your session';
 const message=document.createElement('p');
 message.textContent='Check your connection and try again. Your session has been kept.';
 const retry=document.createElement('button');
 retry.type='button';
 retry.className='btn btn-dark';
 retry.textContent='Retry';
 retry.addEventListener('click',()=>window.location.reload());
 const login=document.createElement('a');
 login.href=toAppPath('login.html');
 login.textContent='Go to login';
 login.addEventListener('click',()=>clearSession());
 panel.append(heading,message,retry,login);
 document.body.replaceChildren(panel);
 clearAppShellPreload();
}

async function init(){
 let verifiedProfile=null;
 // Verify the HttpOnly session cookie before using cached profile information.
 if(PROTECTED_PAGES.has(page)||localStorage.getItem(STORAGE_KEYS.user)){
  try{
   const profile=extractData(await request('/api/auth/me',{auth:false}));
   if(!profile?.id||!normalizeRoleStrict(profile.role))throw new Error('Invalid session response');
   verifiedProfile=profile;
   saveSession('',profile);
  }catch(error){
   if(error.status===401||error.status===403){clearSession();}
   else if(PROTECTED_PAGES.has(page)){
    showSessionVerificationError();
    return;
   }
  }
 }
 try{
 bindPageLoader();
 hydrate();
 if(!verifiedProfile)state.user=null;
 state.uiLanguage=getPreferredUiLanguage();
  document.documentElement.dataset.i18nTitleOriginal=document.title;
  registerPwa();
  bindInstallPromptButton();
  if(PROTECTED_PAGES.has(page)){
   if(!ensurePageAccess(page))return;
   configureProtectedNavigation();
  }
  const shellEligible=PROTECTED_PAGES.has(page);
  if(shellEligible){
   setupAppShell();
   if(!document.body.classList.contains('app-shell-active'))throw new Error('Workspace shell unavailable');
   window.ZynWorkspaceBoot?.ready();
  }
  applyUiLanguage();
  setActiveNav();
  setupResponsiveNav();
  bindSupportContacts();
  scheduleNonCriticalUiTask(()=>annotateResponsiveTables(),120);
  scheduleNonCriticalUiTask(()=>bindMotionElements(),160);
  const result=bindCurrentPage();
  scheduleDomTranslation(document.body);
  return result;
 }finally{
  clearAppShellPreload();
 }
}
init().catch(()=>window.ZynWorkspaceBoot?.fail());

