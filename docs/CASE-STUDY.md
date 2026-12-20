# Case study: Coach Analyzer, manager turnover from a pinned source

**Live.** https://coach-analyzer.vercel.app · **Static preview.** https://coach-analyzer.surge.sh/ ·
**Code.** https://github.com/moamen-altanahy/coach-analyzer-api

Numbers below come from `status.json` (19 December 2026).

## The problem

Football coverage lists managers and win percentages. Nobody answers the question a club actually asks: how long does a manager last
here, how often does the club change, and how many appointments are caretakers who never get the job. That is a retention problem, and
it is answerable from the same rows if they are stored as stints rather than as a table.

## What was built

A dataset of Premier League managers, clubs and stints, scraped through the MediaWiki API from a pinned Wikipedia revision (1386085327),
stored in SQLite, analysed with pandas and served by a Node/Express API that queries the database. The analysis includes manager churn
per club, median and mean tenure, caretaker share, appointment cohorts by decade, the share of one-stint appointments and league-wide
turnover per season. A page with charts shows the tables, and a static preview runs the same page from precomputed stats.

## How it is put together

Python with BeautifulSoup and pandas builds the data and the analysis; SQLite holds it; Express with the built-in `node:sqlite` driver
serves it; the page is vanilla HTML/JS with Chart.js, with Docker for the whole stack. Detail in `docs/ARCHITECTURE.md`; the reasoning in
`docs/DECISIONS.md`.

## The hard parts, and what was done about them

**A dataset that can be checked.** Pinning the Wikipedia revision means the numbers are reproducible; a reviewer can fetch the same
revision and get the same stints.

**An API that queries, not one that forwards a file.** The routes run SQL, so the claim "the backend works" is visible in the code and in
the measured p95 rather than in a JSON dump.

**Reframing the same rows.** Tenure, churn, caretaker share and cohorts are computed from the stints; a win-percentage leaderboard would
have been easier and would have answered nothing.

**Two deployment modes with one source of truth.** The API queries SQLite; the static preview reads a stats file built from the same data,
and the README says which is which.

## Numbers, measured

| Measure | Number | Where it came from |
| --- | --- | --- |
| Tests | 37 (27 unit, 10 end-to-end), 0 failed | `status.json`, 19 December 2026 |
| Coverage | 97.2% statements, 89.36% branches, 100% functions | the coverage summary of that run |
| Response time | p95 17.5 ms over 200 requests, 0 errors | the load test in that run |

## What is deliberately not there

No live scraping: the dataset is a snapshot of a named revision, and a refresh is a commit. No writes: the API is read-only apart from the
error sink. A restore drill runs (scripts/restore-drill.py) and its report is committed at `docs/restore-drill.json`: 4 tables and 883 rows matched after restoring a backup into a scratch database.

---

# دراسة حالة: Coach Analyzer — دوران المدربين من مصدر مثبّت

**النسخة الشغالة.** https://coach-analyzer.vercel.app · **معاينة ثابتة.** https://coach-analyzer.surge.sh/ ·
**الكود.** https://github.com/moamen-altanahy/coach-analyzer-api

الأرقام تحت من `status.json` (19 ديسمبر 2026).

## المشكلة

التغطية الكروية بتعرض المدربين ونسبة الفوز. ومحدش بيجاوب السؤال اللي النادي بيسأله فعلًا: المدرب بيفضل هنا قد إيه، والنادي بيغيّر كام
مرة، وكام تعيين منهم كارتيكر ومخدش الشغل. دي مشكلة retention، وهي قابلة للإجابة من نفس السطور لو اتخزنت كـstints مش كجدول.

## إيه اللي اتبنى

داتاسيت لمدربي الدوري الإنجليزي والأندية والفترات، مسحوب عبر MediaWiki API من نسخة ويكيبيديا مثبّتة (1386085327)، ومتخزن في SQLite،
ومحلّل بـpandas، ومقدّم بـAPI من Node/Express بيستعلم من الداتابيز. والتحليل فيه دوران المدربين لكل نادي، ومتوسط ووسيط مدة البقاء، ونسبة
الكارتيكر، وأجيال التعيين بالعقد، ونسبة التعيينات اللي فضلت فترة واحدة، ودوران الدوري في كل موسم. وصفحة بالرسوم بتعرض الجداول، ومعاينة
ثابتة بتشغّل نفس الصفحة من إحصاءات محسوبة مسبقًا.

## إزاي مبني

Python بـBeautifulSoup وpandas بيبني الداتا والتحليل؛ وSQLite بيحتفظ بيها؛ وExpress مع `node:sqlite` المدمج بيقدمها؛ والصفحة vanilla HTML/JS
مع Chart.js، وDocker للستاك كله. التفاصيل في `docs/ARCHITECTURE.md` والقرارات في `docs/DECISIONS.md`.

## أصعب الحاجات، وإيه اللي اتعمل فيها

**داتا قابلة للتحقق.** تثبيت نسخة ويكيبيديا معناه إن الأرقام قابلة للتكرار؛ والمراجع يجيب نفس النسخة ويطلع نفس الفترات.

**API بيستعلم مش بيبعت ملف.** المسارات بتشغّل SQL، فادعاء "الباك اند شغال" ظاهر في الكود وفي p95 المقاس مش في JSON متحفظ.

**إعادة تأطير نفس السطور.** مدة البقاء والدوران ونسبة الكارتيكر والأجيال محسوبين من الفترات؛ وجدول نسبة فوز كان أسهل وكان هيجاوب ولا
حاجة.

**وضعين نشر بمصدر واحد.** الـAPI بيستعلم من SQLite؛ والمعاينة الثابتة بتقرا ملف إحصاءات مبني من نفس الداتا، والـREADME بيقول مين فيهم إيه.

## الأرقام، مقاسة

| المقياس | الرقم | مصدره |
| --- | --- | --- |
| الاختبارات | 37 (27 unit و10 end-to-end)، صفر فاشل | `status.json`، 19 ديسمبر 2026 |
| التغطية | 97.2% statements، 89.36% branches، 100% functions | ملخص التغطية لنفس التشغيل |
| زمن الاستجابة | p95 = 17.5 مللي على 200 طلب، صفر أخطاء | اختبار الضغط في نفس التشغيل |

## اللي مش موجود بالقصد

مفيش سحب لحظي: الداتا نسخة من revision مسمّى، والتحديث commit. مفيش كتابة: الـAPI للقراءة غير مستقبل الأخطاء. مفيش اختبار استعادة مسجل،
لأن الداتا ملف والسكربت بيعيد إنتاجه.
