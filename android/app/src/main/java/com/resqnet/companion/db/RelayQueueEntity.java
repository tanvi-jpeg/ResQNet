package com.resqnet.companion.db;

import androidx.annotation.NonNull;
import androidx.room.Entity;
import androidx.room.PrimaryKey;

@Entity(tableName = "relay_queue")
public class RelayQueueEntity {
    @PrimaryKey
    @NonNull
    public String messageId = "";
    public String emergencyId;
    public String packetJson;
    public int hopCount;
    public int maximumHops;
    public long expiryTimestamp;
    public String status;
    public int attempts;
    public String sourceDeviceAddress;
}
