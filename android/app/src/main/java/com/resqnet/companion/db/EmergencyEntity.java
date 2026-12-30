package com.resqnet.companion.db;

import androidx.annotation.NonNull;
import androidx.room.Entity;
import androidx.room.PrimaryKey;

@Entity(tableName = "emergencies")
public class EmergencyEntity {
    @PrimaryKey
    @NonNull
    public String emergencyId = "";
    public String victimUid;
    public String victimName;
    public String emergencyType;
    public String severity;
    public int peopleCount;
    public String description;
    public double latitude;
    public double longitude;
    public String locationStatus;
    public String address;
    public String status;
    public int hopCount;
    public int maximumHops;
    public String integrityHash;
    public long createdAt;
    public boolean synced;
}
