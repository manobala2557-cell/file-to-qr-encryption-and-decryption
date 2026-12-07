package com.fileqr.transfer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.util.DisplayMetrics;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.google.mlkit.vision.barcode.BarcodeScanner;
import com.google.mlkit.vision.barcode.BarcodeScannerOptions;
import com.google.mlkit.vision.barcode.BarcodeScanning;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.common.InputImage;

import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

public class ScreenCaptureService extends Service {
    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_DATA = "data";
    private static final String CHANNEL_ID = "fileqr_screen_scan";
    private static final int NOTIFICATION_ID = 4042;
    private static final long MIN_FRAME_INTERVAL_MS = 120L;

    public interface FrameListener {
        void onQrDetected(String rawValue);
        void onStopped();
    }

    private static volatile FrameListener listener;

    public static void setListener(@Nullable FrameListener frameListener) {
        listener = frameListener;
    }

    private MediaProjection mediaProjection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private BarcodeScanner barcodeScanner;
    private final AtomicBoolean isProcessing = new AtomicBoolean(false);
    private long lastProcessTimeMs = 0L;

    private final MediaProjection.Callback projectionCallback = new MediaProjection.Callback() {
        @Override
        public void onStop() {
            stopCaptureAndSelf();
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        BarcodeScannerOptions options = new BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build();
        barcodeScanner = BarcodeScanning.getClient(options);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("FileQR Screen Scanner Active")
            .setContentText("Scanning screen frames for FileQR packets...")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0);
        Intent projectionData = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? intent.getParcelableExtra(EXTRA_DATA, Intent.class)
            : intent.getParcelableExtra(EXTRA_DATA);

        if (resultCode == 0 || projectionData == null) {
            stopCaptureAndSelf();
            return START_NOT_STICKY;
        }

        startProjection(resultCode, projectionData);
        return START_NOT_STICKY;
    }

    private void startProjection(int resultCode, Intent data) {
        MediaProjectionManager manager =
            (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (manager == null) {
            stopCaptureAndSelf();
            return;
        }

        mediaProjection = manager.getMediaProjection(resultCode, data);
        if (mediaProjection == null) {
            stopCaptureAndSelf();
            return;
        }

        captureThread = new HandlerThread("FileQrScreenCapture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());

        // Mandatory on Android 14+ before createVirtualDisplay()
        mediaProjection.registerCallback(projectionCallback, captureHandler);

        DisplayMetrics metrics = getResources().getDisplayMetrics();
        int densityDpi = getResources().getConfiguration().densityDpi;
        float scale = Math.min(1f, 720f / Math.max(1, metrics.widthPixels));
        int width = Math.max(360, Math.round(metrics.widthPixels * scale));
        int height = Math.max(480, Math.round(metrics.heightPixels * scale));

        imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
        imageReader.setOnImageAvailableListener(reader -> {
            Image image = reader.acquireLatestImage();
            if (image == null) return;

            long now = System.currentTimeMillis();
            if (isProcessing.get() || (now - lastProcessTimeMs) < MIN_FRAME_INTERVAL_MS) {
                image.close();
                return;
            }

            isProcessing.set(true);
            lastProcessTimeMs = now;
            processImage(image, width, height);
        }, captureHandler);

        virtualDisplay = mediaProjection.createVirtualDisplay(
            "FileQrScreenScanner",
            width,
            height,
            densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader.getSurface(),
            null,
            captureHandler
        );
    }

    private void processImage(Image image, int width, int height) {
        Bitmap bitmap = null;
        try {
            Image.Plane plane = image.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer();
            int pixelStride = plane.getPixelStride();
            int rowStride = plane.getRowStride();
            int rowPadding = rowStride - pixelStride * width;

            Bitmap padded = Bitmap.createBitmap(
                width + rowPadding / pixelStride,
                height,
                Bitmap.Config.ARGB_8888
            );
            padded.copyPixelsFromBuffer(buffer);

            if (rowPadding > 0) {
                bitmap = Bitmap.createBitmap(padded, 0, 0, width, height);
                padded.recycle();
            } else {
                bitmap = padded;
            }
        } catch (Exception e) {
            isProcessing.set(false);
            return;
        } finally {
            image.close();
        }

        final Bitmap finalBitmap = bitmap;
        InputImage inputImage = InputImage.fromBitmap(finalBitmap, 0);
        barcodeScanner.process(inputImage)
            .addOnSuccessListener(barcodes -> {
                FrameListener activeListener = listener;
                if (activeListener == null) return;
                for (Barcode barcode : barcodes) {
                    String rawValue = barcode.getRawValue();
                    if (rawValue != null && !rawValue.isEmpty()) {
                        activeListener.onQrDetected(rawValue);
                    }
                }
            })
            .addOnCompleteListener(task -> {
                finalBitmap.recycle();
                isProcessing.set(false);
            });
    }

    private void stopCaptureAndSelf() {
        if (virtualDisplay != null) {
            virtualDisplay.release();
            virtualDisplay = null;
        }
        if (imageReader != null) {
            imageReader.setOnImageAvailableListener(null, null);
            imageReader.close();
            imageReader = null;
        }
        if (mediaProjection != null) {
            mediaProjection.unregisterCallback(projectionCallback);
            mediaProjection.stop();
            mediaProjection = null;
        }
        if (captureThread != null) {
            captureThread.quitSafely();
            captureThread = null;
        }
        FrameListener activeListener = listener;
        if (activeListener != null) {
            activeListener.onStopped();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (barcodeScanner != null) {
            barcodeScanner.close();
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "FileQR Screen Scanner",
                NotificationManager.IMPORTANCE_LOW
            );
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }
}