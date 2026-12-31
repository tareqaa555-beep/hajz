'use strict';

// Sample services and team per type of business, so a fresh install looks
// alive. Text is in English and Arabic; other languages use English.
// Each service: [key, emoji, minutes, buffer, priceEN, priceAR, staff keys (empty = everyone)]

const TYPES = {
  barber: {
    staff: [['omar', 'Omar', 'Senior barber', 'عمر', 'حلاق أول'], ['karim', 'Karim', 'Barber', 'كريم', 'حلاق']],
    services: [
      ['cut', '💈', 30, 5, 20, 150, []],
      ['beard', '🧔', 20, 5, 12, 80, []],
      ['combo', '✂️', 45, 5, 28, 200, []],
      ['kids', '👦', 25, 5, 15, 100, ['karim']],
      ['shave', '🪒', 30, 10, 18, 120, ['omar']],
    ],
    text: {
      en: { tagline: 'Sharp cuts, hot towels, good vibes', cut: ['Haircut', 'Wash, cut & style'], beard: ['Beard trim', 'Shape-up with clean lines'], combo: ['Haircut + beard', 'The full refresh'], kids: ['Kids cut', 'Under 12'], shave: ['Hot towel shave', 'Classic straight-razor shave'] },
      ar: { tagline: 'قصات مضبوطة، فوطة حارة، وأجواء حلوة', cut: ['قص شعر', 'غسيل وقص وتصفيف'], beard: ['تهذيب ذقن', 'تحديد وترتيب'], combo: ['قص شعر + ذقن', 'الباقة الكاملة'], kids: ['قص شعر أطفال', 'أقل من 12 سنة'], shave: ['حلاقة بالموس والفوطة الحارة', 'الحلاقة الكلاسيكية'] },
    },
  },
  salon: {
    staff: [['sara', 'Sara', 'Hair stylist', 'سارة', 'مصففة شعر'], ['nour', 'Nour', 'Nail artist', 'نور', 'خبيرة أظافر']],
    services: [
      ['blow', '💇‍♀️', 45, 10, 30, 250, ['sara']],
      ['color', '🎨', 120, 15, 90, 900, ['sara']],
      ['mani', '💅', 45, 10, 25, 200, ['nour']],
      ['pedi', '🦶', 60, 10, 35, 250, ['nour']],
      ['bridal', '👰', 120, 30, 150, 2500, []],
    ],
    text: {
      en: { tagline: 'Hair, nails & a little bit of magic', blow: ['Blow-dry', 'Wash & bouncy blow-dry'], color: ['Hair colour', 'Full colour or balayage'], mani: ['Gel manicure', 'Long-lasting shine'], pedi: ['Spa pedicure', 'Soak, scrub & polish'], bridal: ['Bridal makeup', 'Trial included'] },
      ar: { tagline: 'شعر وأظافر ولمسة سحر', blow: ['سشوار', 'غسيل وسشوار بكثافة'], color: ['صبغة شعر', 'صبغة كاملة أو بالياج'], mani: ['مانيكير جل', 'لمعة تدوم'], pedi: ['باديكير سبا', 'نقع وتقشير وطلاء'], bridal: ['مكياج عروس', 'يشمل البروفة'] },
    },
  },
  clinic: {
    staff: [['ahmed', 'Dr. Ahmed', 'Dentist', 'د. أحمد', 'طبيب أسنان'], ['laila', 'Dr. Laila', 'Orthodontist', 'د. ليلى', 'أخصائية تقويم']],
    services: [
      ['consult', '🩺', 30, 5, 40, 300, []],
      ['follow', '📋', 15, 5, 0, 0, []],
      ['clean', '🦷', 45, 10, 70, 500, ['ahmed']],
      ['white', '✨', 60, 10, 200, 2000, ['ahmed']],
      ['ortho', '😁', 30, 5, 60, 400, ['laila']],
    ],
    text: {
      en: { tagline: 'Gentle care for healthy smiles', consult: ['Consultation', 'Check-up and treatment plan'], follow: ['Follow-up', 'For existing patients'], clean: ['Cleaning & polish', 'Scaling and polishing'], white: ['Teeth whitening', 'In-clinic whitening'], ortho: ['Braces check', 'Adjustment visit'] },
      ar: { tagline: 'رعاية لطيفة لابتسامة صحية', consult: ['معاينة', 'فحص وخطة علاج'], follow: ['متابعة', 'للمرضى الحاليين'], clean: ['تنظيف وتلميع', 'إزالة الجير والتلميع'], white: ['تبييض أسنان', 'تبييض في العيادة'], ortho: ['متابعة تقويم', 'زيارة ضبط التقويم'] },
    },
  },
  coach: {
    staff: [],
    services: [
      ['trial', '👋', 30, 0, 0, 0, []],
      ['pt', '🏋️', 60, 15, 45, 400, []],
      ['online', '💻', 30, 0, 25, 200, []],
      ['nutrition', '🥗', 45, 0, 35, 300, []],
    ],
    text: {
      en: { tagline: 'Stronger every week', trial: ['Free intro session', 'Meet, talk goals, try a workout'], pt: ['Personal training', 'One-to-one session'], online: ['Online check-in', 'Video call'], nutrition: ['Nutrition plan', 'Personalised meal plan'] },
      ar: { tagline: 'أقوى كل أسبوع', trial: ['جلسة تعارف مجانية', 'نتكلم عن هدفك ونجرّب تمرين'], pt: ['تدريب شخصي', 'جلسة فردية'], online: ['متابعة أونلاين', 'مكالمة فيديو'], nutrition: ['نظام غذائي', 'خطة أكل مخصصة لك'] },
    },
  },
  other: {
    staff: [],
    services: [
      ['consult', '💬', 30, 0, 30, 250, []],
      ['session', '⭐', 60, 10, 60, 500, []],
    ],
    text: {
      en: { tagline: 'Book your appointment online', consult: ['Consultation', '30-minute meeting'], session: ['Full session', 'One hour'] },
      ar: { tagline: 'احجز موعدك أونلاين', consult: ['استشارة', 'مقابلة نص ساعة'], session: ['جلسة كاملة', 'ساعة'] },
    },
  },
  doctor_clinic: {
    staff: [['khaled', 'Dr. Khaled', 'General physician', 'د. خالد', 'طبيب عام'], ['sara', 'Dr. Sara', 'Family doctor', 'د. سارة', 'طبيبة أسرة']],
    services: [
      ['consult', '🩺', 20, 5, 40, 300, []],
      ['follow', '📋', 15, 5, 20, 150, []],
      ['full', '🧾', 45, 10, 70, 600, []],
    ],
    text: {
      en: { tagline: 'Everyday care close to you', consult: ['General consultation', 'Initial check & diagnosis'], follow: ['Follow-up visit', 'Review your progress'], full: ['Full check-up', 'Complete care plan'] },
      ar: { tagline: 'رعاية عامة قريبة منك كل يوم', consult: ['معاينة عامة', 'فحص وتشخيص أولي'], follow: ['متابعة', 'زيارة مراجعة لحالتك'], full: ['فحص شامل', 'خطة متابعة كاملة'] },
    },
  },
  park_chalet: {
    staff: [['host', 'Facility host', 'Guest hosting', 'مسؤول تجريبي', 'مسؤول الضيافة']],
    services: [
      ['chalet', '🏡', 480, 30, 120, 15000, []],
      ['family', '🧺', 180, 15, 40, 4000, []],
      ['picnic', '🌿', 120, 10, 25, 2500, []],
    ],
    text: {
      en: { tagline: 'A lovely family day in a quiet place', chalet: ['Full-day chalet', 'Private family daytime stay'], family: ['Family session', 'Private space & facilities'], picnic: ['Outdoor session', 'Shade and calm for the family'] },
      ar: { tagline: 'يوم حلو للعائلة في مكان هادي', chalet: ['شاليه ليوم كامل', 'إقامة نهارية كاملة للعائلة'], family: ['جلسة عائلية', 'مساحة خاصة ومرافق كاملة'], picnic: ['جلسة خارجية', 'ظل وهدوء للعائلة'] },
    },
  },
  hotel: {
    staff: [['reception', 'Front desk', 'Reception', 'موظف استقبال تجريبي', 'استقبال']],
    services: [
      ['single', '🛏️', 60, 0, 90, 8000, []],
      ['double', '🛏️', 60, 0, 130, 12000, []],
      ['suite', '🏨', 60, 0, 220, 20000, []],
    ],
    text: {
      en: { tagline: 'Restful sleep in the heart of the city', single: ['Single room', 'One night stay'], double: ['Double room', 'One night for two'], suite: ['Family suite', 'One night, room for the family'] },
      ar: { tagline: 'راحة ونوم هادي في قلب صنعاء', single: ['غرفة مفردة', 'إقامة ليلة واحدة'], double: ['غرفة مزدوجة', 'إقامة ليلة واحدة لشخصين'], suite: ['جناح عائلي', 'إقامة ليلة واحدة للعائلة'] },
    },
  },
  travel_tourism: {
    staff: [['agent', 'Travel agent', 'Travel consultant', 'موظف سفريات تجريبي', 'مستشار سفر'], ['guide', 'Tour guide', 'Tour guide', 'مرشد تجريبي', 'مرشد سياحي']],
    services: [
      ['advice', '🧭', 30, 0, 30, 300, []],
      ['program', '🗺️', 60, 10, 60, 800, []],
      ['trip', '✈️', 480, 30, 150, 15000, []],
    ],
    text: {
      en: { tagline: 'Trips planned the way you love', advice: ['Travel consultation', 'Ideas and options for your trip'], program: ['Trip program', 'A day-by-day plan made for you'], trip: ['Organized day trip', 'A guided full-day outing'] },
      ar: { tagline: 'رحلات مرتبة مثل ما تحب', advice: ['استشارة سفر', 'أفكار وخيارات لرحلتك'], program: ['برنامج رحلة', 'خطة يوم بيوم على ذوقك'], trip: ['رحلة منظمة ليوم', 'طلعة منظمة بيوم كامل'] },
    },
  },
  transport: {
    staff: [['driver', 'Driver', 'Driver', 'سائق تجريبي', 'سائق نقل'], ['booking', 'Booking clerk', 'Reservations', 'موظف حجز تجريبي', 'حجوزات النقل']],
    services: [
      ['seat', '🚌', 360, 15, 80, 6000, []],
      ['private', '🚐', 240, 15, 120, 10000, []],
      ['cargo', '📦', 180, 15, 90, 7000, []],
    ],
    text: {
      en: { tagline: 'Passengers and cargo, safely there', seat: ['Intercity seat', 'A seat between governorates'], private: ['Private ride', 'A vehicle just for your group'], cargo: ['City cargo', 'Goods moved within the city'] },
      ar: { tagline: 'ركاب وبضائع توصلك بسلام', seat: ['مقعد نقل بين المحافظات', 'مقعدك جاهز للطريق الطويل'], private: ['نقل خاص', 'مركبة خاصة لمجموعتك'], cargo: ['نقل بضائع داخل المدينة', 'ننقل بضاعتك داخل المدينة'] },
    },
  },
};

TYPES.men_salon = TYPES.barber;
TYPES.women_salon = TYPES.salon;
TYPES.dental_clinic = TYPES.clinic;

const KIND_FIELDS = {
  park_chalet: { chalet: { bookingKind: 'day' } },
  hotel: {
    single: { bookingKind: 'nights', units: 5 },
    double: { bookingKind: 'nights', units: 4 },
    suite: { bookingKind: 'nights', units: 2 },
  },
  travel_tourism: { trip: { bookingKind: 'trip', capacity: 20, departureTimes: [540] } },
  transport: {
    seat: { bookingKind: 'trip', capacity: 20, from: 'صنعاء', to: 'عدن', departureTimes: [480, 840] },
    private: { bookingKind: 'trip', capacity: 1, from: 'صنعاء', to: 'عدن', departureTimes: [480, 840] },
  },
};

function loadSample(store, type, lang) {
  const def = TYPES[type] || TYPES.other;
  const ar = lang === 'ar';
  const text = def.text[ar ? 'ar' : 'en'];
  if (!store.settings.tagline) store.updateSettings({ tagline: text.tagline });
  const staffIds = {};
  for (const [key, enName, enTitle, arName, arTitle] of def.staff) {
    const m = store.add('staff', { name: ar ? arName : enName, title: ar ? arTitle : enTitle, photo: '', active: true, hours: null }, { save: false });
    staffIds[key] = m.id;
  }
  for (const [key, emoji, duration, buffer, priceEn, priceAr, who] of def.services) {
    const [name, description] = text[key];
    store.add(
      'services',
      { name, description, emoji, duration, buffer, price: ar ? priceAr : priceEn, active: true, staffIds: who.map((k) => staffIds[k]), bookingKind: 'hour', ...((KIND_FIELDS[type] || {})[key] || {}) },
      { save: false }
    );
  }
  store.save();
}

module.exports = { loadSample, BUSINESS_TYPES: ['barber', 'salon', 'clinic', 'coach', 'other'] };
