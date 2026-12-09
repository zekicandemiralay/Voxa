# Voxa — Kullanım Kılavuzu

Voxa, DICOM görüntülerini (BT, MR, konik ışınlı BT, röntgen, ultrason) ve STL taramalarını açar; kesit kesit ve 3 boyutlu gösterir.

> **Voxa onaylı bir tıbbi cihaz değildir.** Görüntüler, ölçümler, yeniden oluşturmalar ve hizalamalar hatalı olabilir. Tanı ve tedavi kararlarında onaylı yazılımı ve uzman değerlendirmesini esas alın.

## Kurulum

[Son sürümü indirin](https://github.com/zekicandemiralay/Voxa/releases/latest):

| Cihaz | Dosya | İlk açılışta |
|---|---|---|
| Android | `Voxa-Android.apk` | Kurarken "bilinmeyen kaynaklara izin ver" deyin |
| Windows | `…x64-setup.exe` | Uyarı çıkarsa "Ek bilgi → Yine de çalıştır" |
| Mac (M1 ve sonrası) | `…aarch64.dmg` | Sistem Ayarları → Gizlilik ve Güvenlik → "Yine de Aç" |
| Mac (Intel) | `…x64.dmg` | Aynı |

**Hesap gerekmez.** Uygulama kurulur kurulmaz her şeyiyle çalışır, internet de istemez.

## Dosya açmak

- **Dosya veya arşiv aç:** DICOM, STL, PDF, resim ya da bunları içeren **RAR / ZIP**. Arşivi önceden çıkarmanız gerekmez. Şifreli RAR için şifre sorulur.
- **Klasör aç:** bir çekimin bütün klasörünü seçin.
- Bilgisayarda dosya veya klasörü pencereye **sürükleyip bırakabilirsiniz**.
- Başka bir uygulamadan **"Birlikte aç → Voxa"** ya da Android'de **Paylaş → Voxa** da olur.

Açarken ne yapılacağını seçersiniz:

| Seçenek | Anlamı |
|---|---|
| **Bu cihazda sakla** | Listede kalır. Hiçbir yere gönderilmez. |
| **Sunucuma da yükle** | Giriş gerekir. Yedeklenir, diğer cihazlarınızda da görünür. |
| **Sadece görüntüle** | Uygulama kapanınca silinir. |

## Kesitler (BT / MR)

**Görünüm** seçenekleri: Dörtlü, Aksiyel, Koronal, Sagital, 3B, Panoramik. Araç çubuğunda her aracın adı simgesinin altında yazar.

| Ne yapmak istiyorsunuz | Fare | Dokunmatik |
|---|---|---|
| Kesit değiştirmek | Tekerlek (Shift ile 10'ar) | "Gez" aracıyla yukarı / aşağı sürükleyin |
| Bir noktayı üç düzlemde görmek | Tıklayın | Dokunun |
| Yakınlaştırmak | Ctrl + tekerlek (imlecin olduğu yere doğru) · **+** ve **-** tuşları | İki parmak |
| Kaydırmak | Orta tuşla ya da Shift + sol tuşla sürükleyin | İki parmak |
| Parlaklık / kontrast | Sağ tuşla sürükleyin | "Kontrast" aracı |
| Bir görünümü büyütmek | Aynı yere çift tıklayın | Aynı yere çift dokunun |

**3B görünümde:** sol tuşla sürükleyince model döner; **sağ tuşla**, orta tuşla ya da Shift + sol tuşla sürükleyince model imleci birebir izler. Tekerlek (Ctrl gerekmez) imlecin olduğu yere doğru yakınlaştırır; dokunmatik ekranda bir parmak döndürür, iki parmak hem kaydırır hem yakınlaştırır. **+** ve **-** tuşları da yakınlaştırır, **R** başa döndürür.

- **Hazır ayar:** Kemik, Yumuşak doku, Diş, Akciğer, Beyin, Karın parlaklık / kontrast ayarları. "Dosyadaki", çekimin kendi ayarıdır.
- **Kalınlık:** tek kesit yerine kalın bir dilim (ortalama, MIP, MinIP).

**Klavye:** N gez · W kontrast · P kaydır · Z büyüt · D mesafe · A açı · E alan · V değer · C kesit çizgileri · R sıfırla · F tek görünüm / dörtlü · + ve - yakınlaştır · ok tuşları kesit.

## Ölçüm

**Mesafe**, **Açı**, **Alan** (ortalama değeriyle) ve **Değer** (bir noktanın yoğunluğu) araçları araç çubuğundadır. Ölçümler dosyayla birlikte saklanır.

**Silmek için:** 3B görünümde ve STL modellerinde ölçümün yanındaki **✕** düğmesine basın. Kesit görüntülerinde sağdaki paneldeki **Ölçümler** listesini kullanın. Araç çubuğundaki **silgi** düğmesi dosyadaki bütün ölçümleri (onay isteyerek) siler. **Sıfırla** yalnızca görünümü ilk haline getirir, ölçümleri silmez.

Bazı röntgenlerde gerçek ölçek bilgisi yoktur; Voxa bu durumda ölçümlerin yaklaşık ya da piksel cinsinden olduğunu ekranda yazar.

## 3 boyut

Kemik, Diş, Yüz / cilt, Saydam hacim ve MIP görünümleri. **Eşik** kaydırıcısı hangi yoğunluktan itibaren yüzey sayılacağını belirler. Makas düğmesiyle modeli kırpabilirsiniz.

Konik ışınlı BT'lerde (diş tomografisi) yoğunluk değerleri cihazdan cihaza değişir; yüzey eksik ya da gürültülü görünürse eşiği ayarlayın.

## Diş: panoramik

**Panoramik** görünümü çene eğrisini kendisi bulur. Beğenmezseniz **Eğriyi çiz** deyip diş dizisi boyunca noktaları kendiniz koyun. Panoramik üzerinde dokunduğunuz yerin **enine kesiti** gösterilir.

## Diş: üst ve alt çeneyi ayırmak (BT)

3B görünümde sol üstteki **Çeneler** düğmesine basın.

- **Üst çene**, **Alt çene** ve **Diğer yapılar** kutularıyla her birini gizleyip gösterebilirsiniz.
- **Ayrıntılı** renklendirmede üst çene, alt çene ve diş kuronları ayrı renktedir; **Standart** tek renktir.
- **STL olarak kaydet** tek bir çeneyi dışa aktarır.
- **Sıfırla** gizlenen çeneyi geri getirir.

Ayırma yoğunluk ve konuma göre yapılır; anatomiyi tanımaz. Ağızda metal varsa ya da dişler sıkıca kapalıysa yanlış olabilir. Çekimde iki diş dizisi birden yoksa yapılamaz. Elle düzeltme yoktur: sonucu kesitlerle karşılaştırın.

## Diş: BT'de her dişi tek tek bulmak (isteğe bağlı)

Windows ve Mac uygulamalarında. Uygulamayla birlikte gelmez: isterseniz indirirsiniz. Eğitilmiş bir model, diş tomografisindeki (konik ışınlı BT) her dişi kökleriyle birlikte bulur ve FDI numarasını verir; kron, köprü ve implant görürse onları da gösterir.

**İndirmek:** BT'nin 3B görünümünde sol üstteki **Dişler** düğmesine basın (ilk seferinde Voxa kendisi de bir kez sorar). **Gereksinimler ve ayrıntılar** ne ineceğini, bilgisayarınızın yeterli olup olmadığını ve kullanım koşullarını gösterir. **İndir**'e basmadan hiçbir şey inmez. İndirme bir kereliktir (yaklaşık 230–300 MB), bilgisayarda yaklaşık 140 MB yer kaplar.

| | En az | Önerilen |
|---|---|---|
| Sistem | Windows 10/11 (64 bit) veya macOS 13.4+ | aynı |
| Bellek (RAM) | 8 GB | 16 GB |
| İşlemci | 4 çekirdek | 6 çekirdek veya üzeri |
| Boş disk alanı | 600 MB | 1 GB |
| Tarama başına süre | birkaç dakika | yaklaşık bir dakika |

Ekran kartı gerekmez.

**Kullanmak:** **Dişleri bul** düğmesine basın. Bu sırada taramaya bakmaya devam edebilirsiniz. Bittiğinde:

- Diş şemasında bir numaraya dokunmak o dişi gizler ya da gösterir; **Üst çene** / **Alt çene** yazısı bütün sırayı.
- **Yalnız dişler**, **BT ile** ve **Yalnız BT** neyin görüneceğini seçer. **BT ile** görünümde önde olan görünür: kemik ya da cilt bir dişin önündeyse dişi (ve numarasını) örter. **Dişler hep önde görünsün** işaretlenirse dişler taramanın içinden de görünür.
- Panel modelin önünü kapatıyorsa sağ üstündeki okla tek satıra küçültün; dişler ve renkler ekranda kalır.
- Kesit görüntülerinde her dişin sınırı kendi renginde çizilir.
- **Kenarları BT'ye oturt** (ince kesitli taramalarda görünür ve işaretlidir): modelin çizdiği sınır, taramanın kendisinde görünen kenara en çok 0,6 mm kaydırılır. Kaplama, köprü ve implantlar modelin çizdiği gibi kalır. İşareti kaldırırsanız modelin kendi çizimini görürsünüz; kesitlerden ikisini karşılaştırabilirsiniz.
- **STL kaydet** o an açık olan dişleri dışa aktarır. Tek diş açıksa yalnızca o diş kaydedilir.
- Sonuç bu cihazda dosyayla birlikte saklanır, hiçbir zaman yüklenmez; **Sonucu sil** siler.
- Modeli bilgisayardan kaldırmak için: **Ayarlar → Diş bulucu → Kaldır**.

**Her dişi kesitlerden kontrol edin.** Model yanılabilir: eksik diş, yanlış numara, yanlış sınır. Konik ışınlı diş taramaları için yapılmıştır. Ticari kullanım düşünüyorsanız uygulamadaki kullanım koşullarını okuyun.

## Diş taraması (STL): renklendirme ve Bolton analizi

Diş taraması açtığınızda Voxa dişleri **biçimlerinden** kendisi bulur.

- **Ayrıntılı** düğmesi her dişi ayrı renkte ve FDI numarasıyla gösterir.
- **Bolton** düğmesi (ya da sağdaki **Bolton analizi** bölümü) diş genişliklerini ve iki oranı gösterir: **Ön dişler (3–3)**, referans %77,2 ± 1,65 ve **Toplam (6–6)**, referans %91,3 ± 1,91. Fazlalık milimetre olarak yazılır.
- Oranlar için **hem üst hem alt çene taraması** gerekir. Hangi dosyanın hangi çene olduğu dosya adından anlaşılır (üst / alt, upper / lower, maxilla / mandible); yanlışsa bölümdeki listeden seçin.

**Bir sonucu kullanmadan önce her dişi kontrol edin.** **Dişleri tek tek kontrol et** düğmesi sizi dişten dişe götürür; bir diş numarasına dokunmak da o dişi açar. Seçilen diş ısırma yüzünden yakından gösterilir, ölçülen çizginin iki ucunda birer halka vardır.

- **Ucu düzeltmek için halkayı sürükleyin.** Genişlik ve oranlar sürüklerken değişir, bıraktığınızda kaydedilir.
- Alttaki çubukta **‹ ›** (klavyede sol / sağ ok) önceki ve sonraki dişe geçer, **geri al** o dişteki son değişikliği geri alır, **✕** (ya da Esc) kapatır.
- Değiştirdiğiniz dişte programın kendi ölçümü de yazılı kalır (**Programın ölçümü**); **Ona dön** o ölçümü geri getirir.

| Sorun | Ne yapmalı |
|---|---|
| Genişlik yanlış | Halkaları sürükleyin; ya da **İki ucuna dokunarak işaretle**, sonra dişin iki ucuna dokunun |
| Olmayan bir diş işaretlenmiş | **Kaldır** |
| Numaralar kaymış (örneğin eksik diş) | **−1 / +1**: o diş ve arkasındakiler yeniden numaralanır |
| Isırma yüzü yanlış taraftan alınmış | **Ters çevir** |
| Baştan başlamak | **Yeniden otomatik** |

**Bir dişi gizlemek ya da yanlış işareti kaldırmak:** diş numarasına dokunun; alttaki çubukta:

- **Göz** düğmesi o dişi taramadan gizler; yeniden basınca geri gelir. **Gizlenenleri göster** ya da **Sıfırla** hepsini birden getirir. Gizlemek yalnızca görünümü değiştirir: genişlikler ve oranlar aynı kalır ve gizleme saklanmaz.
- **Çöp kutusu** düğmesi, diş olmayan bir yere konmuş işareti kaldırır. Ardından çıkan **… ve arkasındakileri bir öne al** düğmesi numaraları düzeltir. **Geri al** ile dönebilirsiniz.

**Tabloyu kaydet (CSV)** diş genişliklerini ve oranları Excel'de açılan bir dosyaya yazar. Her dişte kullanılan genişlik, programın kendi ölçümü ve elle değiştirilip değiştirilmediği yan yana durur; böylece kumpas ölçümlerinizle karşılaştırabilirsiniz.

Sarı yazılan genişlikler o diş için alışılmadıktır. Düzeltmeleriniz dosyayla birlikte saklanır. 1.2.0 sürümünde otomatik ölçüm kuralları değişti: elle düzeltmediğiniz dişlerin genişliği önceki sürümden biraz farklı çıkabilir. Çapraşık, dönük, kırık ya da eksik dişlerde ve kaba (düşük çözünürlüklü) taramalarda otomatik bulma yanılabilir. Voxa sonucu "normal" ya da "anormal" diye yorumlamaz.

## STL taramayı BT'ye yerleştirmek

BT dosyasını daha önce açtıysanız ve tarama sonradan geldiyse, sağdaki panelde **3B modeller (STL)** bölümündeki **STL ekle** düğmesiyle aynı dosyaya ekleyin. Eklenen tarama tek başına silinemez. Sunucuya yüklenmiş bir dosyada, diğer cihazlarınıza da gider.

**Otomatik:**

1. Sağdaki panelde taramanın altındaki **BT'ye yerleştir** düğmesine, sonra **Otomatik yerleştir**'e basın.
2. Kesitlerde turuncu çizginin diş kenarlarına oturup oturmadığını **gözle kontrol edin**, sonra **Kaydet**. Kaydet'e basmadan hiçbir şey saklanmaz.

Otomatik yerleştirme, kronları görünen bir **çene taraması** ister ve tarama ile BT'de dişlerin **aynı konumda** olmasını gerektirir. Tedavinin başka bir döneminden bir tarama genellikle reddedilir. "Uyum zayıf" yazarsa özellikle dikkatle bakın ya da noktalarla yerleştirin.

**Noktalarla:**

1. Sağdaki panelde taramanın altındaki **BT'ye yerleştir** düğmesine basın.
2. Aynı yeri (örneğin bir diş tepesini) hem taramada hem BT'de işaretleyin. **En az 3 nokta**, birbirinden uzak seçin.
3. **Hizala**, ardından isterseniz **İnce ayar**.
4. Ekrandaki sapma değerine bakın, kesitlerde tarama çizgisinin dişlere oturup oturmadığını **gözle kontrol edin**, sonra **Kaydet**.

## Taramayı BT'den bulunan dişlerle karşılaştırmak

İsteğe bağlı diş bulucu ile (Windows ve Mac uygulamaları). Önce **Dişleri bul** ile dişleri bulun ve taramayı BT'ye yerleştirin; sonra **Dişler** panelinde **STL ile karşılaştır** düğmesine basın.

- Taramanın kronları, çizilen dişe uzaklığına göre renklenir: **yeşil** çok yakın, **sarı–kırmızı** tarama dişin dışında, **mavi** içinde, **gri** karşılaştırılmadı (ör. diş eti).
- Tabloda her diş için fark (mm) ve yüzeyin ne kadarının 0,25 mm içinde kaldığı yazar.
- Farklar yerleştirme hatasını da içerir; hangisinin doğru olduğunu tek başına söylemez. Büyük bir fark görürseniz yerleştirmeyi kesitlerden kontrol edin.
- **Tabloyu kaydet (CSV)** karşılaştırılan çenelerin değerlerini Excel'de açılan bir dosyaya yazar; hasta notlarına ekleyebilirsiniz. Renkli görüntü için 3B görünümdeki kamera düğmesini kullanın.
- Karşılaştırmanın kendisi saklanmaz. Dosya cihazda kayıtlıysa ve yerleştirmeyi kaydettiyseniz, yeniden açtığınızda **STL ile karşılaştır** düğmesine basmak yeter.

## Dışa aktarma

- Kamera düğmesi: ekrandaki görüntüyü kaydeder.
- BT yüzeyini STL olarak kaydetme: 3B baskı veya CAD için. Çeneler ayrıldıysa yalnızca üst ya da alt çene de seçilebilir.
- Yerleştirilmiş taramayı **Hizalı STL** olarak alabilirsiniz.

Dışa aktarılan dosyalar da hasta bilgisidir; kiminle paylaştığınıza dikkat edin.

## Gizlilik

- Hesapsız kullanımda dosyalarınız cihazınızdan çıkmaz; uygulama Quarc sunucusuna bağlanmaz. ("Güncelleme ara" düğmesi yalnızca GitHub'a bakar. İsteğe bağlı diş bulucuyu indirirseniz dosyaları GitHub'dan iner; hiçbir tarama gönderilmez.)
- "Bu cihazda sakla" dediğiniz dosya, giriş yapmış olsanız da gönderilmez.
- **Hasta bilgilerini gizle** (göz simgesi) ad, numara ve doğum tarihini ekrandan kaldırır. Görüntünün **içine yazılmış** yazıları ya da belge ve fotoğrafları gizlemez.
- Uygulamayı silerseniz cihazda saklanan dosyalar da silinir. Hesapsız kullanımda **yedek yoktur**: asıl dosyalarınızı ayrıca saklayın.

## Hesap, yedek ve eşitleme (isteğe bağlı)

Quarc sunucusu olanlar için: **Giriş yap** → dosyayı açarken **Sunucuma da yükle**, ya da kartın **⋮** menüsünden **Sunucuya yükle**. Sunucuya Tailscale bağlantısı üzerinden ulaşılır.

| Menü | Ne olur |
|---|---|
| Cihazdan kaldır (sunucuda kalır) | Yer açar; istediğinizde yeniden indirirsiniz |
| Sunucudan kaldır | Dosya bu cihazda kalır, diğer cihazlardaki kopyalar kaldırılır |
| Her yerden sil | Sunucudan ve tüm cihazlardan silinir, geri alınamaz |
