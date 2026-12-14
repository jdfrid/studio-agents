# גוגל באפליקציית הספקים

ל־Gemini / Veo / Lyria / TTS ול־Cloud Storage אין קריאת יתרת Prepay ב־AI Studio. גוגל לא מפרסמת API ליתרה הזו. האריח בטלפון משתמש במה שכן אפשר לקרוא, לפי הסדר הזה:

1. יתרת קרדיטים בחשבון החיוב של Cloud (`billing.credits.list`).
2. אם אין קרדיט: תקציב פחות הוצאה. ההוצאה מגיעה מייצוא BigQuery, ואם הוא לא מוגדר — מיומן העלויות של Reelmino.
3. מכסת Gemini מול השימוש בפועל (Cloud Monitoring), אם מופעל.
4. מצב חסום אם בשעה האחרונה הייתה שגיאת 402, 429, או חריגת מכסה.

בלי אף אחד מאלה האריח לא מופיע. שגיאת חיוב או מכסה מציגה אריח אדום גם בלי מספר.

אותו חשבון שירות של `GCS_CREDENTIALS_JSON` מבצע את הקריאות. אין מפתח חדש.

## 1. מזהה חשבון החיוב

ב־[Cloud Billing](https://console.cloud.google.com/billing) פותחים את החשבון. המזהה נראה כמו `012345-6789AB-CDEF01`.

## 2. הרשאה לחשבון השירות

בחשבון החיוב: **Account management → Manage permissions**. מוסיפים את כתובת ה־`client_email` מקובץ ה־JSON של GCS, עם התפקיד **Billing Account Viewer** (`roles/billing.viewer`).

בפרויקט עצמו, לאותו חשבון שירות:

- **Monitoring Viewer** (`roles/monitoring.viewer`) — למכסות.
- **BigQuery Job User** (`roles/bigquery.jobUser`) על הפרויקט, ו־**BigQuery Data Viewer** (`roles/bigquery.dataViewer`) על מערך הנתונים של הייצוא — רק אם מפעילים ייצוא.

## 3. הפעלת APIs

בפרויקט: **APIs & Services → Enable**:

- Cloud Billing API
- Cloud Billing Budget API
- Cloud Monitoring API
- Service Usage API
- BigQuery API, רק לייצוא

## 4. תקציב

**Billing → Budgets & alerts → Create budget**. סכום חודשי בדולרים, על הפרויקט של Reelmino. שם התקציב נכנס ל־`GOOGLE_BILLING_BUDGET_NAME`. אפשר במקום זה, או בנוסף, לכתוב את הסכום ב־`GOOGLE_BUDGET_USD`. הערך בקובץ גובר על הסכום שנקרא מה־API.

`GOOGLE_BUDGET_WARN_USD` הוא כמה דולר שנשארו נחשבים נמוך. ברירת המחדל 10. אותו מספר משמש גם לקרדיט (`GOOGLE_CREDIT_WARN_USD`).

## 5. ייצוא הוצאות ל־BigQuery

**Billing → Billing export → BigQuery export → Standard usage cost**. בוחרים פרויקט ומערך נתונים. אחרי שהטבלה נוצרת, השם המלא הוא:

`PROJECT.DATASET.gcp_billing_export_v1_BILLINGACCOUNT`

שמים אותו ב־`GOOGLE_BILLING_EXPORT_TABLE`. הייצוא מגיע באיחור של כמה שעות. בלי הייצוא, ההוצאה היא מה ש־Reelmino רשם ביומן העלויות ל־Gemini ול־Storage.

`GOOGLE_CLOUD_PROJECT` הוא מזהה הפרויקט. הוא גם מסנן את הייצוא לפרויקט הזה, וגם הפרויקט שמריץ את שאילתת BigQuery ואת קריאת המכסה.

## 6. קובץ הסביבה בשרת

ב־`infra/hetzner/.env`:

```bash
GOOGLE_BILLING_ACCOUNT_ID=012345-6789AB-CDEF01
GOOGLE_CLOUD_PROJECT=your-gcp-project
GOOGLE_BILLING_EXPORT_TABLE=your-gcp-project.billing.gcp_billing_export_v1_012345_6789AB_CDEF01
GOOGLE_BILLING_BUDGET_NAME=Reelmino
GOOGLE_BUDGET_USD=50
GOOGLE_BUDGET_WARN_USD=10
```

אחר כך, מתוך מאגר הקוד על השרת:

```bash
bash infra/hetzner/deploy.sh
```

בלי הדיפלוי הזה השרת ממשיך בלי אריח גוגל. האפליקציה בטלפון לא צריכה הגדרה נוספת.
