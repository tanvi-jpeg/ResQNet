package com.resqnet.companion.db;

import androidx.annotation.NonNull;
import androidx.room.Entity;
import androidx.room.PrimaryKey;

@Entity(tableName = "messages")
public class MessageEntity {
    @PrimaryKey
    @NonNull
    public String messageId = "";
    public String emergencyId;
    public String senderId;
    public String recipientRole;
    public String messageType;
    public String payload;
    public double latitude;
    public double longitude;
    public long timestamp;
    public long expiryTimestamp;
    public int hopCount;
    public int maximumHops;
    public String acknowledgementStatus;
    public String integrityHash;
    public boolean synced;
}
