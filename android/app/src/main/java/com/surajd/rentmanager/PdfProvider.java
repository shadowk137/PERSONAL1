package com.surajd.rentmanager;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;

/** Lets the phone's PDF viewer read the one agreement being opened. Holds a single temporary copy, read-only. */
public class PdfProvider extends ContentProvider {
    static Uri put(Context context, String name, byte[] bytes) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file(context))) {
            out.write(bytes);
        }
        return new Uri.Builder().scheme("content").authority("com.surajd.rentmanager.pdf")
                .appendPath(String.valueOf(System.nanoTime())).appendPath(name).build();
    }

    private static File file(Context context) {
        return new File(context.getCacheDir(), "agreement.pdf");
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new SecurityException("Read only");
        return ParcelFileDescriptor.open(file(getContext()), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        MatrixCursor c = new MatrixCursor(new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        c.addRow(new Object[]{uri.getLastPathSegment(), file(getContext()).length()});
        return c;
    }

    @Override
    public String getType(Uri uri) {
        return "application/pdf";
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
