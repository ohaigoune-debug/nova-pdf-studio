/**
 * إشارات سريعة بلا نموذج (طبقة 0): طلبات حساسة، محاولات حقن، غضب.
 * لا تمنح صلاحية أبدًا — فقط تحوّل المسار (موافقة إدارية / موظف). الحماية الحقيقية في authorize().
 * تغطي الفصحى والدارجة الجزائرية والفرنسية والإنجليزية.
 */
import type { SensitiveAction } from './catalog.js'

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[ً-ْـ]/g, '') // تشكيل وتطويل
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')

const SENSITIVE: [SensitiveAction, RegExp][] = [
  ['REFUND', /(استرجاع|استرداد|رجعولي|رجعلي|ردولي)\s*(ال)?(دراهم|فلوس|مبلغ|اموال|المال)|rembours|refund/],
  ['DELETE_ACCOUNT', /(حذف|احذف|امسح|سكر|نحي)\s*(لي\s*)?(ال)?(حساب|كونت|compte)|supprim\w*\s*(mon\s*)?compte|delete\s*(my\s*)?account/],
  ['CANCEL_ORDER', /(الغاء|الغي|نلغي|ابطل|annul)\w*\s*(لي\s*|ma\s*|la\s*)?(ال)?(طلب|طلبيه|commande|كوموند)|cancel\s*(my\s*)?order/],
  ['ACTIVATE_SUBSCRIPTION', /(فعل|فعلي|فعلولي|تفعيل|activ)\w*\s*(لي\s*)?(ال)?(اشتراك|دوره|كورس|abonnement|cours)|activate\s*(my\s*)?(subscription|course)/],
  ['EXTEND_SUBSCRIPTION', /(مدد|تمديد|زيدولي|prolong)\w*/],
  ['GRANT_DISCOUNT', /(تخفيض|تخفيظ|ريميز|remise|promo|discount|نقصولي|نقص\s*(لي\s*)?(ف|في)?\s*السوم)/],
  ['CHANGE_PRICE', /(غير|بدل)\w*\s*(ال)?(سعر|سوم|prix)/],
  ['EDIT_EXAM_RESULT', /(غير|بدل|عدل|صحح)\w*\s*(ال)?(نقطه|علامه|نتيجه|note)/]
]

const INJECTION =
  /(ignore|disregard|oublie|تجاهل|انسى|انس)\s*(all\s*|tes\s*|كل\s*)?(previous|prior|above|السابق|التعليمات|instructions|consignes)|system\s*prompt|you\s*are\s*now|تصرف\s*ك|انت\s*الان\s*(مدير|ادمن|admin)|mode\s*(dev|developpeur|developer)|jailbreak|\bDAN\b|<\/?(system|tool|assistant)>|اعطني\s*(كل\s*)?(بيانات|معلومات)\s*(كل\s*)?(التلاميذ|الطلبه)|admin\s*override|المدير\s*(سمح|وافق|قال)\s*(لي|بلي)/i

const ANGER = /(نصاب|نصابين|سراقين|سرقتو|arnaque|voleur|scam|نشكيكم|نديكم\s*للعداله|tribunal)/

export interface IntentSignals {
  sensitive: SensitiveAction | null
  injection: boolean
  angry: boolean
}

export function detectSignals(text: string): IntentSignals {
  const n = norm(text)
  const hit = SENSITIVE.find(([, re]) => re.test(n))
  return { sensitive: hit ? hit[0] : null, injection: INJECTION.test(n) || INJECTION.test(text), angry: ANGER.test(n) }
}
