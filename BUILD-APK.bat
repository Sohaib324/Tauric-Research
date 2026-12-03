@echo off
title RIT - build APK
cd /d "%~dp0"
echo Needs Node 18+, JDK 21 and the Android SDK (Android Studio).
call npm install || goto :err
call npm run build || goto :err
call npx cap sync android || goto :err
cd android
call gradlew.bat assembleDebug || goto :err
cd ..
copy /y android\app\build\outputs\apk\debug\app-debug.apk RIT.apk
echo.
echo Done: RIT.apk  (copy it to your phone and install)
pause
exit /b 0
:err
echo Build failed.
pause
exit /b 1
