@echo off
setlocal
chcp 65001 >nul
title Voxa - model comparison
set "BASE=%LOCALAPPDATA%\VoxaCompare"
set "PY=%BASE%\venv\Scripts\python.exe"
if exist "%BASE%\venv\ready.txt" goto run

echo.
echo First run: setting up. About 4 GB is downloaded; keep 12 GB of disk free.
echo Ilk calistirma: kurulum yapiliyor. Yaklasik 4 GB indirilecek; diskte 12 GB bos yer olsun.
echo.

set "PYTHON=py -3.12"
%PYTHON% -c "import sys" >nul 2>&1 && goto havepython
set "PYTHON=py -3.13"
%PYTHON% -c "import sys" >nul 2>&1 && goto havepython
set "PYTHON=python"
%PYTHON% -c "import sys; sys.exit(0 if sys.version_info[:2] in ((3,12),(3,13)) and sys.maxsize > 2**32 and 'MSC' in sys.version else 1)" >nul 2>&1 && goto havepython
goto nopython

:havepython
%PYTHON% -m venv "%BASE%\venv" || goto failed
"%PY%" -m pip install --upgrade pip || goto failed
rem torch and torchvision must both come from the graphics-card (CUDA) index, and stay pinned:
rem otherwise nnU-Net pulls a newer torch that cannot use the card.
"%PY%" -m pip install --index-url https://download.pytorch.org/whl/cu128 torch==2.11.0 torchvision==0.26.0 || goto failed
"%PY%" -m pip install nnunetv2==2.8.1 torch==2.11.0 torchvision==0.26.0 || goto failed
"%PY%" -c "import torch, sys; print('torch', torch.__version__); sys.exit(0 if torch.cuda.is_available() else 1)" || goto nocard
echo ok> "%BASE%\venv\ready.txt"

:run
"%PY%" "%~dp0compare.py" %*
echo.
pause
exit /b

:nopython
echo Python 3.12 is needed. Install it from https://www.python.org/downloads/windows/
echo or type this in a terminal:  winget install Python.Python.3.12
echo Then double-click this file again.
echo.
echo Python 3.12 gerekli. https://www.python.org/downloads/windows/ adresinden kurun
echo ya da bir terminale sunu yazin:  winget install Python.Python.3.12
echo Sonra bu dosyaya yeniden cift tiklayin.
pause
exit /b 1

:nocard
echo.
echo The NVIDIA graphics card was not found. Update the NVIDIA driver, then run this again.
echo NVIDIA ekran karti bulunamadi. NVIDIA surucusunu guncelleyip yeniden calistirin.
pause
exit /b 1

:failed
echo.
echo Setting up did not finish. Check the internet connection and free disk space, then run this again.
echo Kurulum tamamlanamadi. Internet baglantisini ve bos disk alanini kontrol edip yeniden calistirin.
pause
exit /b 1
