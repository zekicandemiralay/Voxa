# Diş modeli karşılaştırması

Voxa'nın diş bulucusunu, daha büyük bir model olan [ToothSeg](https://github.com/MIC-DKFZ/ToothSeg) ile aynı BT üzerinde karşılaştırır ve **yalnızca sayılardan oluşan** bir rapor yazar.

Her şey bu bilgisayarda çalışır. İnternetten yalnızca program ve model indirilir; BT hiçbir yere gönderilmez. İkisi de onaylı bir tıbbi cihaz değildir.

## Gerekenler

- Windows 10 veya 11 ve NVIDIA ekran kartı (4 GB'lık bir kartta denendi)
- 32 GB bellek (RAM) önerilir. ToothSeg'in numaralandırma ağı ekran kartına sığmazsa işlemcide çalıştırılır (yaklaşık 21 GB **boş** bellek ister); o da olmazsa daha küçük parçalarla çalışır. Rapor hangisinin kullanıldığını yazar, bu yüzden diğer programları kapatın.
- 12 GB boş disk, internet bağlantısı (ilk seferde yaklaşık 4 GB indirilir)
- Güncel NVIDIA sürücüsü
- [Python 3.12](https://www.python.org/downloads/windows/) (64 bit)
- Voxa **1.6.0 veya daha yeni**

## Adımlar

1. Bu klasörü bilgisayara kopyalayın (arşivse önce açın).
2. Voxa'da BT'yi açın, 3B görünümde **Dişler** ile diş bulucuyu çalıştırın (ilk seferde indirmenizi ister). Hiçbir dişi gizlemeyin.
3. **Kenarları BT'ye oturt** işaretliyken **STL kaydet**. Dosyaya örneğin `disler-oturtulmus.stl` adını verin.
4. İşareti kaldırıp yeniden **STL kaydet**. Başka bir ad verin: `disler-model.stl`.
5. Aynı hastanın ağız içi taraması varsa (BT ile aynı döneme ait olmalı; **çok işe yarar**): yan panelde **STL ekle**, sonra **BT'ye yerleştir** → **Otomatik yerleştir** → kesitlerden kontrol edin → **Kaydet** → **Hizalı STL**. Üst ve alt çene varsa ikisini de yapın.
6. Oyun, tarayıcı gibi diğer programları kapatın ve `run.bat` dosyasına çift tıklayın. Windows uyarırsa **Ek bilgi → Yine de çalıştır**.
7. Pencere sırayla dosyaları sorar. Her birini pencerenin üzerine sürükleyip Enter'a basın. BT için DICOM dosyalarının olduğu **klasörü** sürükleyin.
8. Bitince `results\report.txt` dosyasını gönderin. İlk kurulum internet hızına bağlıdır; karşılaştırmanın kendisi 4 GB'lık kartlı bir dizüstünde yaklaşık 10 dakika sürdü.

**Yalnızca `report.txt` gönderin.** `results` klasöründeki diğer dosyalar ile kaydettiğiniz STL dosyaları hasta verisidir.

İki modeli gözle karşılaştırmak için `results\toothseg-teeth.stl` ile `disler-oturtulmus.stl` dosyasını Voxa'da birlikte açın (BT olmadan, STL olarak): aynı yerde dururlar ve her biri ayrı ayrı gizlenebilir. İki modelin aynı sonucu vermesi ikisinin de doğru olduğunu göstermez; kökleri bir diş hekimi gözüyle değerlendirmek gerekir.

---

# Tooth model comparison

Compares Voxa's tooth finder with [ToothSeg](https://github.com/MIC-DKFZ/ToothSeg), a larger model, on the same CT and writes a report of **numbers only**.

Everything runs on this computer. Only the program and the model are downloaded; the CT is not sent anywhere. Neither is a certified medical device.

## What is needed

- Windows 10 or 11 with an NVIDIA graphics card (tried on a 4 GB one)
- 32 GB of RAM recommended. If ToothSeg's numbering network does not fit on the card, it is run on the processor (this wants about 21 GB of memory **free**); failing that, it works in smaller blocks. The report says which was used, so close other programs.
- 12 GB of free disk, an internet connection (about 4 GB is downloaded the first time)
- A current NVIDIA driver
- [Python 3.12](https://www.python.org/downloads/windows/) (64-bit)
- Voxa **1.6.0 or newer**

## Steps

1. Copy this folder to the computer (unpack it first if it is an archive).
2. Open the CT in Voxa and run the tooth finder with **Teeth** in the 3D view (it asks to download it the first time). Do not hide any tooth.
3. With **Fit edges to the CT** ticked, press **Save as STL**. Name the file e.g. `teeth-fitted.stl`.
4. Untick it and **Save as STL** again, under another name: `teeth-model.stl`.
5. If there is an intraoral scan of the same patient from the same time as the CT (**very useful**): **Add STL** in the side panel, then **Place on CT** → **Auto place** → check on the slices → **Save** → **Aligned STL**. Do both jaws if there are two.
6. Close games, browsers and other programs, then double-click `run.bat`. If Windows warns, choose **More info → Run anyway**.
7. The window asks for the files one at a time. Drag each onto the window and press Enter. For the CT, drag the **folder** with the DICOM files.
8. When it has finished, send `results\report.txt`. The first setup depends on the internet connection; the comparison itself took about 10 minutes on a laptop with a 4 GB card.

**Send only `report.txt`.** The other files in `results`, and the STL files you saved, are patient data.

## What the report holds

The computer and graphics card; the CT's size and voxel size; which teeth each model found and under which numbers; for each tooth, how much the two outlines overlap and how far apart their surfaces are; how far each is from the crowns of the intraoral scan; time and memory used. No names, file names or pictures.

## Reading it

Two models agreeing does not show that either is right. The intraoral scan is the only independent measurement here, and it covers crowns only: roots need a dentist's eye. To look at the two side by side, open `results\toothseg-teeth.stl` and your `teeth-fitted.stl` together in Voxa (as STL files, without the CT): they lie in the same place, and each can be switched on and off.

## Licences

ToothSeg's code is Apache-2.0 and its trained weights are CC BY 4.0 (Isensee, Rokuss, Krämer and colleagues, German Cancer Research Center; [weights](https://doi.org/10.5281/zenodo.14893540)). It builds on [nnU-Net](https://github.com/MIC-DKFZ/nnUNet). Nothing of it is included here; `run.bat` and `compare.py` download it.
