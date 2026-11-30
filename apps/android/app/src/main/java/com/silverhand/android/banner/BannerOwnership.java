package com.silverhand.android.banner;

import java.util.UUID;

/** All decisions are made on the Activity main thread before mutating its renderer. */
public final class BannerOwnership {
    private String generation;
    private int latest;
    private boolean enteredRenderer;
    private String activeId;

    public String connect() {
        invalidate();
        generation = UUID.randomUUID().toString();
        return generation;
    }

    public void invalidate() {
        generation = null;
        latest = 0;
        enteredRenderer = false;
        activeId = null;
    }

    public boolean current(String owner) {
        return generation != null && generation.equals(owner);
    }

    public boolean reserve(String owner, int request) {
        if (!current(owner) || request <= latest) return false;
        advance(request);
        return true;
    }

    private void advance(int request) {
        latest = request;
        enteredRenderer = false;
        activeId = null;
    }

    public void enteredRenderer(String id) {
        enteredRenderer = true;
        activeId = id;
    }

    public boolean owns(String owner, int request, String id) {
        return current(owner) && request == latest && activeId != null && activeId.equals(id);
    }

    public boolean dismiss(String owner, int request, String id) {
        if (!owns(owner, request, id)) return false;
        activeId = null;
        return true;
    }

    public enum Cancellation { SUPERSEDED, NEVER_SHOWN, MAY_HAVE_SHOWN }

    public Cancellation cancel(String owner, int request) {
        if (!current(owner) || request < latest || request <= 0) return Cancellation.SUPERSEDED;
        if (request > latest) advance(request);
        activeId = null;
        // Once a renderer can have presented the item, even successful teardown
        // does not authorize displaying the same item again in the DOM.
        return enteredRenderer ? Cancellation.MAY_HAVE_SHOWN : Cancellation.NEVER_SHOWN;
    }
}
