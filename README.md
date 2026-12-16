# Basra Online

Arkadaşlarınla linkten oynayacağın Basra oyunu. 2'ye 2, isimle arkadaş ekleme,
yeşil çevrimiçi noktası, oyuna davet, oda kodu, boş koltukta bot.

## Bilgisayarda deneme

```
npm install
npm start
```

Sonra tarayıcıda `http://localhost:3000` aç.

Test: `npm test` (4 oyuncuyla tam bir el oynar, kuralları kontrol eder).

## Ücretsiz internete koyma (Render — önerilen)

1. https://render.com adresine git, **kendi e-postanla ücretsiz hesap aç**
   (hesap senin adına olur, şifre sende kalır, kart istemez).
2. "New +" → "Web Service" seç.
3. Bu klasörü bir GitHub deposuna koyup bağla, ya da Render'ın
   "Deploy an existing image / upload" yolunu kullan.
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Plan: **Free**
4. Render sana `https://basra-....onrender.com` gibi bir link verir.
5. Linki arkadaşlarına gönder. Herkes isim koyar (örn. Hüso27, Haso27),
   birbirini arar, arkadaş ekler, oyuna davet eder.

Not: Ücretsiz planda oyun bir süre kullanılmazsa uyur; ilk açılış
30-60 saniye sürebilir, sonra normal hızlanır. Oyun durumu bellekte
tutulur; sunucu yeniden başlarsa isimler/arkadaşlıklar sıfırlanır
(oyuncular isimlerini tekrar koyar).

Alternatifler aynı şekilde çalışır: Railway, Fly.io.
Hepsinde tek gereken: `npm install` + `npm start`, port ortam
değişkeni `PORT` (sunucu bunu otomatik okur).

## Kurallar (oyuna gömülü)

- 52 kart, 4 oyuncu, 2'ye 2; yerde 4 açık, herkese 4'er.
- Dağıtan tarak atar, solundaki keser; daban açık durur,
  daban Vale çıkarsa bir üstü açılır.
- Sayı kartı toplamla yer (10 → 3+7, 9+1, istersen hepsi);
  ne yiyeceğini oyuncu seçer, "Ye"ye basar. Kız/Papaz sadece aynısını yer.
- Vale yerdeki her şeyi alır, basra sayılmaz.
- Masayı Vale'siz temizlemek Basra (+10, sesli "Basra!").
- Sondan önceki Vale ile toplayıp son Vale boş masaya düşerse
  "Off ya, kel yere düştü!" sesi gelir.
- Puan: 26'dan çok kart +13, Basra +10, Sinek 2 = 2, Karo 10 = 3,
  As ve Vale 1'er. Maç hedefi seçilir (51/101/151/201/301).
