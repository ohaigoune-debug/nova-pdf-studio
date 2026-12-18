#!/usr/bin/env python3
"""Generates Localizable.strings for ar / en / fr.

The app's source strings are Arabic: code calls L("…") with the Arabic text as key.
This table gives the English and French text for every key. Run from apps/nova-board/ios:

    python3 scripts/make_strings.py          # writes NovaBoard/Resources/{ar,en,fr}.lproj/Localizable.strings
    python3 scripts/make_strings.py --check  # fails if a key used in the code has no translation (CI)
"""
import os, re, sys

T = {
    # Library
    "كل الدفاتر": ("All notebooks", "Tous les carnets"),
    "الأخيرة": ("Recents", "Récents"),
    "المفضلة": ("Favourites", "Favoris"),
    "المجلدات": ("Folders", "Dossiers"),
    "مجلد": ("Folder", "Dossier"),
    "مجلد جديد": ("New folder", "Nouveau dossier"),
    "مجلد فرعي": ("Subfolder", "Sous-dossier"),
    "اسم المجلد": ("Folder name", "Nom du dossier"),
    "حذف المجلد (تبقى محتوياته)": ("Delete folder (contents are kept)", "Supprimer le dossier (le contenu est conservé)"),
    "سلة المحذوفات": ("Trash", "Corbeille"),
    "السلة فارغة": ("Trash is empty", "La corbeille est vide"),
    "إفراغ السلة": ("Empty trash", "Vider la corbeille"),
    "لا توجد دفاتر هنا بعد": ("No notebooks here yet", "Aucun carnet ici pour l’instant"),
    "لا نتائج": ("No results", "Aucun résultat"),
    "أنشئ سبورة أو دفترًا جديدًا، أو استورد ملف PDF لتكتب عليه.": ("Create a board or a notebook, or import a PDF to write on.", "Créez un tableau ou un carnet, ou importez un PDF pour écrire dessus."),
    "ابحث في العناوين والتصنيفات والملاحظات": ("Search titles, tags and notes", "Rechercher dans les titres, étiquettes et notes"),
    "استيراد PDF": ("Import PDF", "Importer un PDF"),
    "دفتر جديد": ("New notebook", "Nouveau carnet"),
    "سبورة جديدة": ("New board", "Nouveau tableau"),
    "ابدأ الدرس فورًا": ("Start teaching right away", "Commencez le cours tout de suite"),
    "اختر المقاس والقالب": ("Choose size and template", "Choisissez le format et le modèle"),
    "اكتب فوق ملفاتك": ("Write on your documents", "Écrivez sur vos documents"),
    "سبورة": ("Board", "Tableau"),
    "استعادة": ("Restore", "Restaurer"),
    "حذف نهائي": ("Delete permanently", "Supprimer définitivement"),
    "إعادة التسمية": ("Rename", "Renommer"),
    "إزالة من المفضلة": ("Remove from favourites", "Retirer des favoris"),
    "إضافة إلى المفضلة": ("Add to favourites", "Ajouter aux favoris"),
    "التصنيفات": ("Tags", "Étiquettes"),
    "مثال: بلاغة، ثالثة ثانوي": ("e.g. rhetoric, final year", "ex. : rhétorique, terminale"),
    "افصل بين التصنيفات بفاصلة.": ("Separate tags with a comma.", "Séparez les étiquettes par une virgule."),
    "بلا مجلد": ("No folder", "Aucun dossier"),
    "نقل إلى مجلد": ("Move to folder", "Déplacer vers un dossier"),
    "تكرار": ("Duplicate", "Dupliquer"),
    "نقل إلى السلة": ("Move to trash", "Mettre à la corbeille"),
    "نسخة": ("copy", "copie"),
    "دفتر مسترجع": ("Recovered notebook", "Carnet récupéré"),
    "اسم الدفتر": ("Notebook name", "Nom du carnet"),
    "حفظ": ("Save", "Enregistrer"),
    "إلغاء": ("Cancel", "Annuler"),
    "إنشاء": ("Create", "Créer"),
    "حسنًا": ("OK", "OK"),
    "إغلاق": ("Close", "Fermer"),
    "تنبيه": ("Notice", "Attention"),
    "تعذّر استيراد ملف PDF.": ("The PDF could not be imported.", "Impossible d’importer le PDF."),
    "تعذّر فتح هذا الدفتر.": ("This notebook could not be opened.", "Impossible d’ouvrir ce carnet."),
    "درس تجريبي": ("Sample lesson", "Leçon d’exemple"),
    "ملاحظة خاصة بالأستاذ: ذكّر التلاميذ بالواجب.": ("Teacher’s private note: remind the students about homework.", "Note privée de l’enseignant : rappeler le devoir aux élèves."),
    # New notebook
    "العنوان": ("Title", "Titre"),
    "مثال: البلاغة — الحصة 3": ("e.g. Rhetoric — lesson 3", "ex. : Rhétorique — séance 3"),
    "مقاس الصفحة": ("Page size", "Format de page"),
    "المقاس": ("Size", "Format"),
    "مقاس مخصص": ("Custom size", "Format personnalisé"),
    "مخصص": ("Custom", "Personnalisé"),
    "A4 أفقي": ("A4 landscape", "A4 paysage"),
    "العرض": ("Width", "Largeur"),
    "الارتفاع": ("Height", "Hauteur"),
    "الخلفية": ("Background", "Fond"),
    "اللون": ("Colour", "Couleur"),
    "القالب": ("Template", "Modèle"),
    "دفتر بلا عنوان": ("Untitled notebook", "Carnet sans titre"),
    # Papers and templates
    "ورقة بيضاء": ("White paper", "Papier blanc"),
    "ورقة عاجية": ("Ivory paper", "Papier ivoire"),
    "سبورة سوداء": ("Blackboard", "Tableau noir"),
    "سبورة خضراء": ("Green board", "Tableau vert"),
    "أزرق داكن": ("Dark blue", "Bleu nuit"),
    "فارغة": ("Blank", "Vierge"),
    "مسطرة": ("Ruled", "Ligné"),
    "مربعات": ("Squared", "Quadrillé"),
    "منقطة": ("Dotted", "Pointillé"),
    "هندسية": ("Isometric", "Isométrique"),
    "ورق ميليمتري": ("Graph paper", "Papier millimétré"),
    "Cornell": ("Cornell", "Cornell"),
    "رياضيات (معلم)": ("Maths (axes)", "Maths (repère)"),
    "كتابة عربية": ("Arabic writing", "Écriture arabe"),
    "خريطة ذهنية": ("Mind map", "Carte mentale"),
    "جدول مقارنة": ("Comparison table", "Tableau comparatif"),
    "محاضرة": ("Lecture", "Cours"),
    "عرض تعليمي": ("Teaching slide", "Diapositive"),
    "تصوير الدروس": ("Lesson filming", "Tournage de cours"),
    "صورة": ("Image", "Image"),
    "الخلفية والقوالب": ("Background & templates", "Fond et modèles"),
    "لون الورقة أو السبورة": ("Paper or board colour", "Couleur du papier ou du tableau"),
    "لون آخر": ("Other colour", "Autre couleur"),
    "وضوح الخطوط": ("Line visibility", "Visibilité des lignes"),
    "المسافة بين الخطوط": ("Line spacing", "Espacement des lignes"),
    "اتجاه من اليمين إلى اليسار (الهامش يمينًا)": ("Right-to-left layout (margin on the right)", "Disposition de droite à gauche (marge à droite)"),
    "خلفياتي المحفوظة": ("My saved backgrounds", "Mes fonds enregistrés"),
    "حفظ الإعداد الحالي": ("Save current setup", "Enregistrer ce réglage"),
    "احفظ خلفية بألوانك ومسافاتك لتعيد استعمالها في أي دفتر.": ("Save a background with your colours and spacing to reuse it in any notebook.", "Enregistrez un fond avec vos couleurs et espacements pour le réutiliser dans n’importe quel carnet."),
    "استعمال صورة أو PDF خلفيةً ثابتة لهذه الصفحة": ("Use an image or a PDF as this page’s fixed background", "Utiliser une image ou un PDF comme fond fixe de cette page"),
    "كل الصفحات": ("All pages", "Toutes les pages"),
    "هذه الصفحة": ("This page", "Cette page"),
    "حذف": ("Delete", "Supprimer"),
    # Pens and tools
    "حبر جاف": ("Ballpoint", "Stylo à bille"),
    "حبر سائل": ("Fountain pen", "Stylo-plume"),
    "قلم رصاص": ("Pencil", "Crayon"),
    "قلم الخط العربي": ("Arabic calligraphy pen", "Calame (calligraphie arabe)"),
    "قلم توضيح (ماركر)": ("Marker", "Marqueur"),
    "فرشاة": ("Brush", "Pinceau"),
    "قلم تحديد شفاف": ("Highlighter", "Surligneur"),
    "خط متعرج": ("Wavy line", "Trait ondulé"),
    "خط متقطع": ("Dashed line", "Trait en tirets"),
    "خط منقط": ("Dotted line", "Trait pointillé"),
    "سهم": ("Arrow", "Flèche"),
    "كل الأقلام": ("All pens", "Tous les stylos"),
    "تحريك الصور والملصقات": ("Move images and stickers", "Déplacer images et autocollants"),
    "نيون": ("Neon", "Néon"),
    "رسم هندسي": ("Geometry pen", "Stylo géométrique"),
    "كتابة متلاشية": ("Fading ink", "Encre éphémère"),
    "ليزر": ("Laser pointer", "Pointeur laser"),
    "ممحاة جزئية": ("Partial eraser", "Gomme partielle"),
    "ممحاة الخط الكامل": ("Stroke eraser", "Gomme de trait"),
    "تحديد وتحريك": ("Lasso: select and move", "Lasso : sélectionner et déplacer"),
    "حجم الممحاة": ("Eraser size", "Taille de la gomme"),
    "قلم مفضل": ("Favourite pen", "Stylo favori"),
    "إلى المفضلة": ("Add to favourites", "Aux favoris"),
    "السماكة": ("Thickness", "Épaisseur"),
    "الشفافية": ("Opacity", "Opacité"),
    "زاوية القَطّة": ("Nib angle", "Angle du bec"),
    "تنعيم الخط": ("Smoothing", "Lissage"),
    "مدة البقاء": ("Lifetime", "Durée"),
    "حساسية الضغط": ("Pressure sensitivity", "Sensibilité à la pression"),
    "حساسية ميل القلم": ("Tilt sensitivity", "Sensibilité à l’inclinaison"),
    "الضغط وميل القلم يعملان تلقائيًا مع Apple Pencil في هذا القلم.": ("Pressure and tilt work automatically with Apple Pencil for this pen.", "La pression et l’inclinaison fonctionnent automatiquement avec l’Apple Pencil pour ce stylo."),
    "لون مخصص": ("Custom colour", "Couleur personnalisée"),
    "اسحب لتحريك شريط الأدوات": ("Drag to move the toolbar", "Faites glisser pour déplacer la barre d’outils"),
    # Images and stickers
    "إدراج صورة أو ملصق": ("Insert image or sticker", "Insérer une image ou un autocollant"),
    "صورة من المعرض": ("Photo from library", "Photo de la photothèque"),
    "صورة من الملفات": ("Image from Files", "Image depuis Fichiers"),
    "التقاط صورة بالكاميرا": ("Take a photo", "Prendre une photo"),
    "ملصقات": ("Stickers", "Autocollants"),
    "كلمات": ("Words", "Mots"),
    "رموز": ("Symbols", "Symboles"),
    "إلى الأمام": ("Bring to front", "Premier plan"),
    "إلى الخلف": ("Send to back", "Arrière-plan"),
    "قفل الموضع": ("Lock position", "Verrouiller la position"),
    "فك القفل": ("Unlock", "Déverrouiller"),
    "اضغط صورة أو ملصقًا لتحديده، ثم اسحبه لتحريكه": ("Tap an image or sticker to select it, then drag to move it", "Touchez une image ou un autocollant pour le sélectionner, puis faites-le glisser"),
    "تم — العودة إلى الكتابة": ("Done — back to writing", "Terminé — revenir à l’écriture"),
    "تعذّر إدراج الصورة.": ("The image could not be inserted.", "Impossible d’insérer l’image."),
    "مهم": ("Important", "Important"),
    "تذكّر": ("Remember", "À retenir"),
    "قاعدة": ("Rule", "Règle"),
    "مثال": ("Example", "Exemple"),
    "ملاحظة": ("Note", "Remarque"),
    "تمرين": ("Exercise", "Exercice"),
    "واجب": ("Homework", "Devoir"),
    "ممتاز": ("Excellent", "Excellent"),
    "انتبه": ("Careful", "Attention"),
    "خلاصة": ("Summary", "Résumé"),
    "سؤال": ("Question", "Question"),
    "الحل": ("Solution", "Solution"),
    # Editor
    "المكتبة": ("Library", "Bibliothèque"),
    "تراجع": ("Undo", "Annuler l’action"),
    "إعادة": ("Redo", "Rétablir"),
    "الصفحة السابقة": ("Previous page", "Page précédente"),
    "الصفحة التالية": ("Next page", "Page suivante"),
    "إضافة صفحة": ("Add page", "Ajouter une page"),
    "صفحة جديدة بالخلفية نفسها": ("New page with the same background", "Nouvelle page avec le même fond"),
    "إدراج صفحات من PDF": ("Insert pages from a PDF", "Insérer les pages d’un PDF"),
    "الصفحات": ("Pages", "Pages"),
    "صفحة": ("Page", "Page"),
    "تصدير ومشاركة": ("Export & share", "Exporter et partager"),
    "PDF مع الكتابة": ("PDF with ink", "PDF avec l’écriture"),
    "PDF دون الكتابة": ("PDF without ink", "PDF sans l’écriture"),
    "الصفحة الحالية صورةً": ("Current page as image", "Page actuelle en image"),
    "جارٍ التصدير…": ("Exporting…", "Exportation…"),
    "تعذّر التصدير.": ("Export failed.", "Échec de l’exportation."),
    "الإعدادات": ("Settings", "Réglages"),
    "الكتابة بالإصبع": ("Draw with finger", "Écrire au doigt"),
    "موضع شريط الأدوات": ("Toolbar position", "Position de la barre d’outils"),
    "يسار": ("Left", "Gauche"),
    "يمين": ("Right", "Droite"),
    "أسفل": ("Bottom", "Bas"),
    "تصغير": ("Zoom out", "Zoom arrière"),
    "تكبير": ("Zoom in", "Zoom avant"),
    "ملاءمة الصفحة": ("Fit page", "Ajuster la page"),
    "محذوفة مؤخرًا": ("Recently deleted", "Supprimées récemment"),
    "استعادة الصفحة": ("Restore page", "Restaurer la page"),
    "إظهار في العرض": ("Show in presentation", "Afficher dans la présentation"),
    "إخفاء من العرض": ("Hide from presentation", "Masquer dans la présentation"),
    "تعذّر حفظ الصفحة. تحقق من المساحة المتاحة على الجهاز.": ("The page could not be saved. Check the free space on this device.", "Impossible d’enregistrer la page. Vérifiez l’espace disponible sur l’appareil."),
    "تعذّر حفظ الدفتر. تحقق من المساحة المتاحة على الجهاز.": ("The notebook could not be saved. Check the free space on this device.", "Impossible d’enregistrer le carnet. Vérifiez l’espace disponible sur l’appareil."),
    "تعذّر استيراد الملف.": ("The file could not be imported.", "Impossible d’importer le fichier."),
    "تعذّر قراءة ملف PDF.": ("The PDF could not be read.", "Impossible de lire le PDF."),
    # Presentation
    "شاشة الجمهور": ("Audience screen", "Écran du public"),
    "مطابق": ("Mirror", "Miroir"),
    "عرض نظيف": ("Clean", "Épuré"),
    "وضع المقدِّم": ("Presenter", "Présentateur"),
    "الجمهور يرى ما تراه بتكبيرك وتحريكك، ممتدًّا ليملأ الشاشة، دون الأدوات.": ("The audience sees what you see, with your zoom and scrolling, extended to fill the screen, without the tools.", "Le public voit ce que vous voyez, avec votre zoom et votre défilement, étendu pour remplir l’écran, sans les outils."),
    "الصفحة بعرض الشاشة كاملًا دون أدوات. الصفحة الطويلة تتبع موضع كتابتك، وتكبيرك لا يغيّر حجمها عند الجمهور.": ("The page across the full width of the screen, without tools. A tall page follows where you write, and your zoom does not change its size for the audience.", "La page sur toute la largeur de l’écran, sans outils. Une page haute suit l’endroit où vous écrivez, et votre zoom ne change pas sa taille pour le public."),
    "الصفحة كاملة، أو كادر تثبّته على جزء منها، مع ملاحظاتك والمؤقت عندك.": ("The whole page, or a frame you lock on part of it, with your notes and timer on the iPad.", "La page entière, ou un cadre que vous verrouillez sur une partie, avec vos notes et le minuteur sur l’iPad."),
    "تفتح سبورة جديدة بمقاس الشاشة وتعرضها كاملة للجمهور.": ("Opens a new board in the shape of the screen and shows it whole to the audience.", "Ouvre un nouveau tableau au format de l’écran et l’affiche en entier au public."),
    "شاشة خارجية متصلة": ("External display connected", "Écran externe connecté"),
    "نافذة الجمهور مفتوحة": ("Audience window open", "Fenêtre du public ouverte"),
    "لا توجد شاشة خارجية": ("No external display", "Aucun écran externe"),
    "صِل الآيباد بالشاشة عبر USB-C أو HDMI أو AirPlay. إن ظهر التطبيق كاملًا على الشاشة بدل العرض المستقل، افتح نافذة الجمهور واسحبها إلى الشاشة الخارجية.": ("Connect the iPad to the screen with USB-C, HDMI or AirPlay. If the whole app appears on the screen instead of the separate picture, open the audience window and drag it to the external display.", "Reliez l’iPad à l’écran en USB-C, HDMI ou AirPlay. Si toute l’app apparaît sur l’écran au lieu de l’image séparée, ouvrez la fenêtre du public et faites-la glisser sur l’écran externe."),
    "افتح نافذة الجمهور": ("Open audience window", "Ouvrir la fenêtre du public"),
    "ما يراه الجمهور الآن": ("What the audience sees now", "Ce que voit le public"),
    "وضع العرض": ("Display mode", "Mode d’affichage"),
    "إظلام": ("Blackout", "Écran noir"),
    "تجميد": ("Freeze", "Figer"),
    "تسليط": ("Spotlight", "Projecteur"),
    "حجم دائرة التسليط — اسحب على الصفحة لتحريكها": ("Spotlight size — drag on the page to move it", "Taille du projecteur — faites glisser sur la page pour le déplacer"),
    "كادر الجمهور": ("Audience frame", "Cadre du public"),
    "ثبّت ما أراه الآن": ("Lock on my current view", "Verrouiller sur ma vue"),
    "الصفحة كاملة": ("Whole page", "Page entière"),
    "بعد التثبيت يمكنك التكبير والتحريك على الآيباد للكتابة الدقيقة دون أن يتغير ما يراه الجمهور.": ("Once locked, you can zoom and move on the iPad for precise writing without changing what the audience sees.", "Une fois verrouillé, vous pouvez zoomer et vous déplacer sur l’iPad pour écrire avec précision sans changer ce que voit le public."),
    "التالي": ("Next", "Suivant"),
    "السابق": ("Previous", "Précédent"),
    "هذه آخر صفحة": ("This is the last page", "C’est la dernière page"),
    "إيقاف المؤقت": ("Pause timer", "Mettre le minuteur en pause"),
    "تشغيل المؤقت": ("Start timer", "Lancer le minuteur"),
    "تصفير المؤقت": ("Reset timer", "Remettre le minuteur à zéro"),
    "ملاحظاتي لهذه الصفحة": ("My notes for this page", "Mes notes pour cette page"),
    "لا تظهر للجمهور": ("Hidden from the audience", "Invisible pour le public"),
    # Live studio
    "استوديو البث": ("Live studio", "Studio de diffusion"),
    "أنا يسارًا + السبورة": ("Me on the left + board", "Moi à gauche + tableau"),
    "السبورة + أنا يمينًا": ("Board + me on the right", "Tableau + moi à droite"),
    "السبورة كاملة": ("Board only", "Tableau seul"),
    "أنا في دائرة صغيرة": ("Me in a small circle", "Moi dans un petit cercle"),
    "التخطيط": ("Layout", "Disposition"),
    "الكاميرا": ("Camera", "Caméra"),
    "كاميرا الآيباد الأمامية": ("iPad front camera", "Caméra avant de l’iPad"),
    "كاميرا الآيباد الخلفية": ("iPad back camera", "Caméra arrière de l’iPad"),
    "عكس الصورة كالمرآة": ("Mirror the picture", "Inverser l’image comme un miroir"),
    "اسمح للتطبيق باستعمال الكاميرا من الإعدادات.": ("Allow camera access for this app in Settings.", "Autorisez l’accès à la caméra pour cette app dans Réglages."),
    "فتح الإعدادات": ("Open Settings", "Ouvrir Réglages"),
    "لا توجد كاميرا. وصّل كاميرا USB بالآيباد.": ("No camera. Plug a USB camera into the iPad.", "Aucune caméra. Branchez une caméra USB sur l’iPad."),
    "الكاميرا متوقفة مؤقتًا: يستعملها تطبيق آخر.": ("Camera paused: another app is using it.", "Caméra en pause : une autre app l’utilise."),
    "تعذّر تشغيل الكاميرا.": ("Could not start the camera.", "Impossible de démarrer la caméra."),
    "الخروج من وضع البث": ("Leave broadcast mode", "Quitter le mode diffusion"),
    "تسجيل": ("Record", "Enregistrer"),
    "تسجيل الحصة": ("Record the lesson", "Enregistrer le cours"),
    "إيقاف التسجيل": ("Stop recording", "Arrêter l’enregistrement"),
    "تعذّر بدء التسجيل.": ("Could not start recording.", "Impossible de démarrer l’enregistrement."),
    "لم يُحفظ التسجيل.": ("The recording was not saved.", "L’enregistrement n’a pas été sauvegardé."),
    "التسجيل يعمل دون صوت: اسمح للتطبيق باستعمال الميكروفون من الإعدادات.": ("Recording without sound: allow microphone access for this app in Settings.", "Enregistrement sans son : autorisez l’accès au micro pour cette app dans Réglages."),
    "لا توجد مساحة كافية على الآيباد لبدء التسجيل.": ("Not enough free space on the iPad to start recording.", "Pas assez d’espace libre sur l’iPad pour démarrer l’enregistrement."),
    "توقّف التسجيل: امتلأت مساحة الآيباد.": ("Recording stopped: the iPad is out of space.", "Enregistrement arrêté : l’iPad n’a plus d’espace."),
    "إعدادات البث والتسجيلات": ("Broadcast settings and recordings", "Réglages de diffusion et enregistrements"),
    "سبورة جديدة بمقاس البث": ("New board in broadcast size", "Nouveau tableau au format diffusion"),
    "بث مباشر (بجانب الكاميرا)": ("Live (beside the camera)", "Direct (à côté de la caméra)"),
    "الاسم تحت الصورة": ("Name under the picture", "Nom sous l’image"),
    "مثال: الأستاذ أحمد": ("Example: Mr. Ahmed", "Exemple : M. Ahmed"),
    "اتركه فارغًا لإخفائه.": ("Leave it empty to hide it.", "Laissez vide pour le masquer."),
    "للبث عبر Zoom": ("Going live with Zoom", "Diffuser avec Zoom"),
    "في Zoom على هذا الآيباد: مشاركة المحتوى ← الشاشة ← بدء البث، ثم ارجع إلى NOVA Board.": ("In Zoom on this iPad: Share Content → Screen → Start Broadcast, then come back to NOVA Board.", "Dans Zoom sur cet iPad : Partager du contenu → Écran → Démarrer la diffusion, puis revenez à NOVA Board."),
    "كل ما على الشاشة يراه الحاضرون، فشغّل «عدم الإزعاج» قبل الحصة.": ("Everyone sees everything on the screen, so turn on Do Not Disturb before the lesson.", "Les participants voient tout l’écran : activez « Ne pas déranger » avant le cours."),
    "التسجيلات": ("Recordings", "Enregistrements"),
    "لا توجد تسجيلات بعد.": ("No recordings yet.", "Aucun enregistrement pour l’instant."),
    "مشاركة أو حفظ التسجيل": ("Share or save the recording", "Partager ou enregistrer la vidéo"),
    "حذف التسجيل": ("Delete the recording", "Supprimer l’enregistrement"),
    "تشغيل التسجيل": ("Play the recording", "Lire l’enregistrement"),
    "حذف هذا التسجيل نهائيًا؟": ("Delete this recording permanently?", "Supprimer définitivement cet enregistrement ?"),
}

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "NovaBoard")


def used_keys():
    keys = set()
    pat = re.compile(r'(?<![A-Za-z0-9_])L\("((?:[^"\\]|\\.)*)"\)')
    for d, _, files in os.walk(ROOT):
        for f in files:
            if f.endswith(".swift"):
                keys.update(pat.findall(open(os.path.join(d, f), encoding="utf-8").read()))
    return keys


def esc(s):
    return s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def main():
    used = used_keys()
    missing = sorted(used - set(T))
    unused = sorted(set(T) - used)
    if missing:
        print("Missing translations:\n  " + "\n  ".join(missing))
    if unused:
        print("Unused entries:\n  " + "\n  ".join(unused))
    if "--check" in sys.argv:
        sys.exit(1 if missing else 0)
    for i, lang in enumerate(["ar", "en", "fr"]):
        d = os.path.join(ROOT, "Resources", f"{lang}.lproj")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "Localizable.strings"), "w", encoding="utf-8") as f:
            f.write("/* Generated by scripts/make_strings.py — do not edit by hand. */\n")
            for k in sorted(T):
                v = k if lang == "ar" else T[k][i - 1]
                f.write(f'"{esc(k)}" = "{esc(v)}";\n')
    print(f"{len(T)} strings × 3 languages written; {len(used)} keys used in code.")
    sys.exit(1 if missing else 0)


if __name__ == "__main__":
    main()
